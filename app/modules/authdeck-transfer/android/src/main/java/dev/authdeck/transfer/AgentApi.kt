package dev.authdeck.transfer

import java.io.IOException
import java.security.MessageDigest
import java.util.Collections
import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.BufferedSink
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Bytes moved between a socket and a file per read or write. */
const val IO_BUFFER_BYTES = 256 * 1024

private val JSON = "application/json".toMediaType()
private val OCTET_STREAM = "application/octet-stream".toMediaType()
private const val HTTP_PARTIAL_CONTENT = 206

/** An error or chunk reply is a small JSON object; more than this is read no further. */
const val MAX_ERROR_BODY_BYTES = 64L * 1024

/** A status or finish JSON reply can list chunk hashes, but never more than this. */
const val MAX_JSON_STATUS_BODY_BYTES = 2L * 1024 * 1024

/** The `code` of an [AgentRefusal] whose body went past [MAX_ERROR_BODY_BYTES]. */
const val REPLY_TOO_LARGE = "reply_too_large"

/** Positional reads from the file being uploaded. Safe to share between threads. */
interface ByteSource : AutoCloseable {
  /** When the file was last changed, as the phone tells it now; another number each time means it was written to. */
  val modifiedAt: Long

  /** Reads up to [length] bytes at [position] into [buffer]; -1 at the end of the file. */
  fun read(position: Long, buffer: ByteArray, length: Int): Int
}

/** Positional writes into the file being downloaded. Safe to share between threads. */
interface ByteTarget : AutoCloseable {
  fun write(position: Long, buffer: ByteArray, length: Int)

  /** Makes everything written so far durable (fdatasync), so a chunk is only marked done once it is on disk. */
  fun flush()

  fun size(): Long
}

/** What `GET /ft/v1/transfers/:id` says: the chunks done (upload) or read for sending (download), with the agent's hashes. */
data class AgentStatus(val size: Long, val chunkSize: Int, val chunkSha256: Map<Int, String>)

fun newSha256(): MessageDigest = MessageDigest.getInstance("SHA-256")

/**
 * The transfer port's routes for one transfer (docs/file-transfer.md, "On the transfer port").
 * Every call can be cancelled from another thread with [cancelAll], which is how pause and
 * cancel stop requests in flight.
 */
class AgentApi(
  private val client: OkHttpClient,
  address: AgentAddress,
  private val transferId: String,
) {
  private val transferUrl = "${address.baseUrl}/ft/v1/transfers/$transferId"
  private val inFlight: MutableSet<Call> = Collections.synchronizedSet(mutableSetOf())

  @Volatile private var cancelled = false

  fun status(token: String): AgentStatus =
    execute(authorized(token, "").get().build()) { response ->
      parseJsonReply(response, MAX_JSON_STATUS_BODY_BYTES) { json ->
        val chunks = json.getJSONArray("chunks")
        val hashes = (0 until chunks.length()).associate { i ->
          chunks.getJSONObject(i).let { it.getInt("index") to it.getString("sha256") }
        }
        AgentStatus(json.getLong("size"), json.getInt("chunkSize"), hashes)
      }
    }

  /** Sends one chunk and returns the agent's SHA-256 of what it wrote. */
  fun putChunk(token: String, index: Int, body: RequestBody): String =
    execute(authorized(token, "/chunks/$index").put(body).build()) { response ->
      parseJsonReply(response, MAX_ERROR_BODY_BYTES) { json ->
        json.getString("sha256")
      }
    }

  /** Fetches chunk [index] of [plan] and hands its bytes to [onBytes] as they arrive. */
  fun getChunk(token: String, plan: ChunkPlan, index: Int, onBytes: (ByteArray, Int) -> Unit) {
    val request = authorized(token, "/data").header("Range", plan.rangeHeader(index)).get().build()
    execute(request) { response ->
      checkChunkReply(response, index)
      val source = response.body!!.source()
      val buffer = ByteArray(IO_BUFFER_BYTES)
      val length = plan.length(index)
      var received = 0
      while (received < length) {
        val read = source.read(buffer, 0, minOf(buffer.size, length - received))
        if (read < 0) throw IOException("Chunk $index ended after $received of $length bytes.")
        onBytes(buffer, read)
        received += read
      }
    }
  }

  /** Upload: asks the agent to check [manifest] and place the file. Returns the name it saved under. */
  fun finishUpload(token: String, manifest: List<String>): String {
    val body = JSONObject().put("sha256", JSONArray(manifest)).toString().toRequestBody(JSON)
    return execute(authorized(token, "/finish").post(body).build()) { response ->
      parseJsonReply(response, MAX_JSON_STATUS_BODY_BYTES) { json ->
        json.getString("savedAs")
      }
    }
  }

  /** Download: closes the transfer on the agent; its tokens die. */
  fun finishDownload(token: String) {
    execute(authorized(token, "/finish").post("{}".toRequestBody(JSON)).build()) { }
  }

  /** Stops every request in flight and every later one: they fail with IOException. */
  fun cancelAll() {
    cancelled = true
    synchronized(inFlight) { inFlight.forEach(Call::cancel) }
  }

  private fun authorized(token: String, suffix: String): Request.Builder =
    Request.Builder().url(transferUrl + suffix).header("Authorization", "Bearer $token")

  private fun <T> execute(request: Request, onSuccess: (Response) -> T): T {
    val call = client.newCall(request)
    inFlight.add(call)
    try {
      if (cancelled) call.cancel()
      return call.execute().use { response ->
        if (!response.isSuccessful) throw refusalFrom(response)
        onSuccess(response)
      }
    } catch (failure: IOException) {
      // What broke this connection broke the idle ones too, as a lost Wi-Fi does: the next try opens a new one.
      if (failure !is AgentRefusal) client.connectionPool.evictAll()
      throw failure
    } finally {
      inFlight.remove(call)
    }
  }

  private fun checkChunkReply(response: Response, index: Int) {
    val chunkHeader = response.header("X-Chunk-Index")
    if (response.code != HTTP_PARTIAL_CONTENT || chunkHeader != index.toString()) {
      throw IOException("The computer answered chunk $index with status ${response.code} and chunk $chunkHeader.")
    }
  }

  /** The refusal a non-2xx reply stands for, read from a body of at most [MAX_ERROR_BODY_BYTES]. */
  private fun refusalFrom(response: Response): AgentRefusal {
    val text = boundedBody(response, MAX_ERROR_BODY_BYTES) ?: return AgentRefusal(response.code, REPLY_TOO_LARGE)
    val json = runCatching { JSONObject(text) }.getOrNull()
    val code = json?.optString("error").takeUnless { it.isNullOrEmpty() } ?: "http_${response.code}"
    val chunks = json?.optJSONArray("chunks")?.let(::parseChunkIndices).orEmpty()
    return AgentRefusal(response.code, code, chunks)
  }

  private fun <T> parseJsonReply(response: Response, maxBytes: Long, parse: (JSONObject) -> T): T {
    val text = boundedBody(response, maxBytes) ?: throw AgentRefusal(response.code, REPLY_TOO_LARGE)
    return try {
      parse(JSONObject(text))
    } catch (malformed: JSONException) {
      throw IOException("The computer sent a malformed JSON reply.", malformed)
    }
  }

  private fun parseChunkIndices(array: JSONArray): List<Int> =
    (0 until array.length()).mapNotNull { i ->
      when (val element = array.opt(i)) {
        is Int -> element
        is Long -> element.takeIf { it in Int.MIN_VALUE..Int.MAX_VALUE }?.toInt()
        else -> null
      }
    }.distinct()

  /** The response body as text, or null when it is longer than [maxBytes]: then it is not read further. */
  private fun boundedBody(response: Response, maxBytes: Long): String? {
    val source = response.body?.source() ?: return ""
    // request() buffers at most the bytes asked for; true means there is more than the limit.
    if (source.request(maxBytes + 1)) return null
    return source.buffer.readUtf8()
  }
}

/**
 * One chunk of the source as a request body: read at its offset and written to the socket,
 * hashed on the way, in one pass. One-shot, because a second write would hash twice.
 */
class HashingChunkBody(
  private val source: ByteSource,
  private val offset: Long,
  private val length: Int,
  private val digest: MessageDigest,
  private val onBytes: (Int) -> Unit,
) : RequestBody() {
  override fun contentType() = OCTET_STREAM

  override fun contentLength(): Long = length.toLong()

  override fun isOneShot(): Boolean = true

  override fun writeTo(sink: BufferedSink) {
    val buffer = ByteArray(IO_BUFFER_BYTES)
    var sent = 0
    while (sent < length) {
      val read = readSource(source, offset + sent, buffer, minOf(buffer.size, length - sent))
      digest.update(buffer, 0, read)
      sink.write(buffer, 0, read)
      sent += read
      onBytes(read)
    }
  }
}

/** The file being uploaded cannot be read any more. */
class SourceUnreadableException(message: String, cause: Throwable? = null) : IOException(message, cause)

/** The file being uploaded got shorter than the size it was offered with. */
class SourceShorterException : IOException("The file got shorter while it was being sent.")

/** Writing the received bytes failed; [isDiskFull] when the device ran out of space. */
class TargetWriteException(val isDiskFull: Boolean, cause: Throwable) :
  IOException(if (isDiskFull) "The phone ran out of space." else "Could not write the received file.", cause)

/** A positional read that fails loudly as [SourceUnreadableException] or [SourceShorterException], never as a retryable network error. */
fun readSource(source: ByteSource, position: Long, buffer: ByteArray, length: Int): Int {
  val read = try {
    source.read(position, buffer, length)
  } catch (error: IOException) {
    throw SourceUnreadableException("The file can no longer be read.", error)
  }
  if (read < 0) throw SourceShorterException()
  return read
}

/** Hashes one chunk of the source without sending it: only for chunks an earlier run sent. */
fun hashChunk(source: ByteSource, plan: ChunkPlan, index: Int): String {
  val digest = newSha256()
  val buffer = ByteArray(IO_BUFFER_BYTES)
  val length = plan.length(index)
  var done = 0
  while (done < length) {
    val read = readSource(source, plan.offset(index) + done, buffer, minOf(buffer.size, length - done))
    digest.update(buffer, 0, read)
    done += read
  }
  return digest.digest().toHex()
}
