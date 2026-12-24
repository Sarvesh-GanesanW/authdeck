package dev.authdeck.transfer

import java.net.InetAddress
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.json.JSONArray
import org.json.JSONObject

/**
 * An in-memory stand-in for the agent's transfer port (docs/file-transfer.md), served over TLS on
 * 127.0.0.1 with a self-signed P-256 certificate that names no host, like the real one. Faults
 * are switched on per test.
 */
class FakeAgent(val size: Long, val chunkSize: Int, download: ByteArray? = null) : AutoCloseable {
  val transferId = "0123456789abcdef0123456789abcdef"
  private val certificate = HeldCertificate.Builder().ecdsa256().commonName("AuthDeck Agent file transfer").build()
  val pin: String = spkiSha256Hex(certificate.certificate)
  private val server = MockWebServer()
  private val plan = ChunkPlan(size, chunkSize)

  /** Upload: what arrived. Download: what is served. */
  val bytes: ByteArray = download ?: ByteArray(size.toInt())
  private val doneSha256 = ConcurrentHashMap<Int, String>()
  private val validTokens = ConcurrentHashMap.newKeySet<String>().apply { add(FIRST_TOKEN) }
  val requests = AtomicInteger()

  /** Connections that carried at least one request. */
  val connections = AtomicInteger()
  private var together: CountDownLatch? = null

  // Faults.
  val busyOnce: MutableSet<Int> = ConcurrentHashMap.newKeySet()
  val missingAtFirstFinish = mutableListOf<Int>()
  val corruptOnceOnSend: MutableSet<Int> = ConcurrentHashMap.newKeySet()
  @Volatile var revokeTokenAfterRequests = Int.MAX_VALUE
  @Volatile var sourceChanged = false
  @Volatile var alwaysUnavailable = false
  /** This many requests, after the token check, are refused as over the agent's per-device connection limit. */
  val tooManyConnectionsReplies = AtomicInteger()
  /** Every request is answered with a 302 to the status route, which a follower would then fetch. */
  @Volatile var redirectEverything = false
  /** Every request is refused with a 400 whose body has this many bytes; 0 for the normal JSON. */
  @Volatile var errorBodyBytes = 0
  /** The first finish is done, but its reply never arrives; what comes after it is answered with this status and code. */
  @Volatile var losesFinishReply: Pair<Int, String>? = null
  /** Runs when a finish arrives, before it is answered. */
  @Volatile var onFinish: () -> Unit = {}
  @Volatile var finishes = 0
    private set

  init {
    val handshake = HandshakeCertificates.Builder().heldCertificate(certificate).build()
    server.useHttps(handshake.sslSocketFactory(), false)
    server.dispatcher = object : Dispatcher() {
      override fun dispatch(request: RecordedRequest): MockResponse = handle(request)
    }
    server.start(InetAddress.getByName("127.0.0.1"), 0)
  }

  val address: AgentAddress get() = AgentAddress("127.0.0.1", server.port, pin)

  fun allow(token: String) = validTokens.add(token)

  fun doneChunks(): Set<Int> = doneSha256.keys.toSet()

  /** Holds the chunks that arrive back until [count] are here at once, so there are that many connections. */
  fun holdUntil(count: Int) {
    together = CountDownLatch(count)
  }

  override fun close() = server.shutdown()

  private fun handle(request: RecordedRequest): MockResponse {
    val count = requests.incrementAndGet()
    if (request.sequenceNumber == 0) connections.incrementAndGet()
    if (count > revokeTokenAfterRequests) validTokens.remove(FIRST_TOKEN)
    losesFinishReply?.takeIf { finishes > 0 }?.let { (status, code) -> return refuse(status, code) }
    val token = request.getHeader("Authorization")?.removePrefix("Bearer ")
    if (token !in validTokens) return refuse(401, "token_unknown")
    if (alwaysUnavailable) return refuse(503, "busy")
    if (tooManyConnectionsReplies.getAndUpdate { if (it > 0) it - 1 else 0 } > 0) return refuse(503, "too_many_connections")
    if (redirectEverything && !request.path!!.endsWith("/redirected")) {
      return MockResponse().setResponseCode(302).setHeader("Location", "/ft/v1/transfers/$transferId/redirected")
    }
    if (errorBodyBytes > 0) {
      return MockResponse().setResponseCode(400).setHeader("Content-Type", "application/json").setBody(okio.Buffer().write(ByteArray(errorBodyBytes) { 'x'.code.toByte() }))
    }
    val path = request.path!!.removePrefix("/ft/v1/transfers/$transferId")
    return when {
      request.method == "GET" && path == "" -> status()
      request.method == "PUT" && path.startsWith("/chunks/") -> putChunk(path.removePrefix("/chunks/").toInt(), request.body.readByteArray())
      request.method == "GET" && path == "/data" -> getChunk(request.getHeader("Range")!!)
      request.method == "POST" && path == "/finish" -> finish(JSONObject(request.body.readUtf8()))
      else -> refuse(405, "method_not_allowed")
    }
  }

  private fun status(): MockResponse {
    val chunks = JSONArray(doneSha256.entries.sortedBy { it.key }.map { JSONObject().put("index", it.key).put("sha256", it.value) })
    return json(200, JSONObject().put("id", transferId).put("size", size).put("chunkSize", chunkSize).put("chunks", chunks))
  }

  private fun putChunk(index: Int, body: ByteArray): MockResponse {
    if (busyOnce.remove(index)) return refuse(409, "chunk_busy")
    together?.run {
      countDown()
      await(HOLD_SECONDS, TimeUnit.SECONDS)
    }
    if (body.size != plan.length(index)) return refuse(400, "wrong_length")
    body.copyInto(bytes, plan.offset(index).toInt())
    val sha256 = sha256(body)
    doneSha256[index] = sha256
    return json(200, JSONObject().put("index", index).put("sha256", sha256))
  }

  private fun getChunk(range: String): MockResponse {
    if (sourceChanged) return refuse(409, "source_changed")
    val start = range.removePrefix("bytes=").substringBefore('-').toLong()
    val index = (start / chunkSize).toInt()
    val chunk = bytes.copyOfRange(plan.offset(index).toInt(), (plan.offset(index) + plan.length(index)).toInt())
    doneSha256[index] = sha256(chunk)
    val sent = if (corruptOnceOnSend.remove(index)) chunk.copyOf().also { it[0] = (it[0] + 1).toByte() } else chunk
    return MockResponse().setResponseCode(206).setHeader("X-Chunk-Index", index).setBody(okio.Buffer().write(sent))
  }

  @Synchronized
  private fun finish(body: JSONObject): MockResponse {
    finishes++
    onFinish()
    if (losesFinishReply != null) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
    if (!body.has("sha256")) return json(200, JSONObject().put("size", size))
    if (finishes == 1 && missingAtFirstFinish.isNotEmpty()) {
      missingAtFirstFinish.forEach(doneSha256::remove)
      return refuse(409, "chunks_missing", JSONArray(missingAtFirstFinish))
    }
    val manifest = body.getJSONArray("sha256")
    val wrong = (0 until plan.chunkCount).filter { manifest.getString(it) != doneSha256[it] }
    if (wrong.isNotEmpty()) return refuse(409, "chunk_mismatch", JSONArray(wrong))
    return json(200, JSONObject().put("savedAs", "source.bin").put("size", size))
  }

  private fun refuse(status: Int, code: String, chunks: JSONArray? = null): MockResponse =
    json(status, JSONObject().put("error", code).put("message", code).apply { chunks?.let { put("chunks", it) } })

  private fun json(status: Int, body: JSONObject) =
    MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body.toString())

  companion object {
    const val FIRST_TOKEN = "ft1_first"
    private const val HOLD_SECONDS = 5L

    fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).toHex()
  }
}

class ByteArraySource(private val bytes: ByteArray) : ByteSource {
  @Volatile override var modifiedAt = 1L

  override fun read(position: Long, buffer: ByteArray, length: Int): Int {
    if (position >= bytes.size) return -1
    val count = minOf(length.toLong(), bytes.size - position).toInt()
    bytes.copyInto(buffer, 0, position.toInt(), position.toInt() + count)
    return count
  }

  override fun close() = Unit
}

class ByteArrayTarget(capacity: Int) : ByteTarget {
  val bytes = ByteArray(capacity)
  private var highest = 0L

  @Synchronized
  override fun write(position: Long, buffer: ByteArray, length: Int) {
    buffer.copyInto(bytes, position.toInt(), 0, length)
    highest = maxOf(highest, position + length)
  }

  override fun flush() = Unit

  @Synchronized
  override fun size(): Long = highest

  override fun close() = Unit
}
