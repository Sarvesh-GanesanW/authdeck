package dev.authdeck.transfer

import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import org.json.JSONObject

const val TEST_TAG = "AuthdeckTransferTest"
const val MIB = 1024 * 1024
const val CHUNK_SIZE = 16 * MIB

/** Keeps the test app visible, which Android requires to schedule a user-initiated job. */
class OnScreenActivity : Activity()

/** The host's agent harness (src/androidTest/host/agent-harness.mts), reached from the emulator as 10.0.2.2. */
object Harness {
  private const val DEVICE_ID = "android-instrumented"
  private val base: String =
    InstrumentationRegistry.getArguments().getString("harness") ?: "http://10.0.2.2:47701"

  fun uploadOffer(name: String, size: Long): JSONObject =
    post("/control/upload-offer", JSONObject().put("name", name).put("size", size).put("chunkSize", CHUNK_SIZE))

  fun downloadOffer(path: String): JSONObject =
    post("/control/download-offer", JSONObject().put("path", path).put("chunkSize", CHUNK_SIZE))

  fun token(transferId: String): String = post("/control/token", JSONObject().put("transferId", transferId)).getString("token")

  fun makeSource(size: Long): JSONObject = post("/harness/source", JSONObject().put("size", size))

  fun received(name: String): JSONObject = get("/harness/received?name=${Uri.encode(name)}")

  fun puts(transferId: String): Int = get("/harness/puts?id=$transferId").getInt("puts")

  /** The spike sends the pin as base64; the module's contract takes lowercase hex. */
  fun pinHex(offer: JSONObject): String = Base64.decode(offer.getString("spkiSha256"), Base64.DEFAULT).toHex()

  private fun post(path: String, body: JSONObject): JSONObject = request("POST", path, body.put("deviceId", DEVICE_ID).toString())

  private fun get(path: String): JSONObject = request("GET", path, null)

  private fun request(method: String, path: String, body: String?): JSONObject {
    val connection = URL(base + path).openConnection() as HttpURLConnection
    connection.requestMethod = method
    if (body != null) {
      connection.doOutput = true
      connection.outputStream.use { it.write(body.toByteArray()) }
    }
    val code = connection.responseCode
    val text = (if (code < 400) connection.inputStream else connection.errorStream).bufferedReader().use { it.readText() }
    check(code < 400) { "harness $method $path answered $code" }
    return JSONObject(text)
  }
}

/** Records what the manager reports, and waits for a transfer's end. */
class RecordingEvents : TransferEvents {
  data class End(val kind: String, val code: TransferErrorCode? = null, val savedUri: String? = null, val savedName: String? = null)

  private val ends = ConcurrentHashMap<String, End>()
  private val latches = ConcurrentHashMap<String, CountDownLatch>()
  val firstProgress = ConcurrentHashMap<String, Long>()
  val lastProgress = ConcurrentHashMap<String, Long>()
  val paused = ConcurrentHashMap<String, PauseReason>()
  val needsToken = ConcurrentHashMap.newKeySet<String>()
  val shared = java.util.concurrent.CopyOnWriteArrayList<SharedItem>()

  private fun latch(id: String) = latches.getOrPut(id) { CountDownLatch(1) }

  private fun end(id: String, end: End) {
    ends.putIfAbsent(id, end)
    latch(id).countDown()
  }

  fun awaitEnd(id: String, minutes: Long = 10): End {
    check(latch(id).await(minutes, TimeUnit.MINUTES)) { "transfer ${id.take(8)} did not end within $minutes min" }
    return ends.getValue(id)
  }

  override fun progress(transferId: String, bytesDone: Long, bytesTotal: Long, bytesPerSecond: Long) {
    firstProgress.putIfAbsent(transferId, bytesDone)
    lastProgress[transferId] = bytesDone
  }

  override fun done(transferId: String, size: Long, savedUri: String?, savedName: String?) =
    end(transferId, End("done", savedUri = savedUri, savedName = savedName))

  override fun failed(transferId: String, code: TransferErrorCode, message: String) = end(transferId, End("failed", code))

  override fun cancelled(transferId: String) = end(transferId, End("cancelled"))

  override fun paused(transferId: String, reason: PauseReason) {
    paused[transferId] = reason
  }

  override fun needsToken(transferId: String) {
    needsToken += transferId
  }

  override fun shared(items: List<SharedItem>) {
    shared += items
  }
}

/** A file of [size] pseudo-random bytes in Downloads, as a `content://` URI the way a picker hands one over. */
data class PhoneFile(val uri: Uri, val name: String, val size: Long, val sha256: String)

fun createPhoneFile(context: Context, size: Long, seed: Int): PhoneFile {
  val name = "authdeck-test-${Random.nextInt(Int.MAX_VALUE)}.bin"
  val values = ContentValues().apply {
    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
    put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/AuthDeckTestSources")
  }
  val uri = checkNotNull(context.contentResolver.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), values))
  val digest = newSha256()
  val random = Random(seed)
  val buffer = ByteArray(MIB)
  context.contentResolver.openOutputStream(uri)!!.use { out ->
    var written = 0L
    while (written < size) {
      random.nextBytes(buffer)
      val count = minOf(buffer.size.toLong(), size - written).toInt()
      out.write(buffer, 0, count)
      digest.update(buffer, 0, count)
      written += count
    }
  }
  return PhoneFile(uri, name, size, digest.digest().toHex())
}

fun sha256Of(context: Context, uri: Uri): String {
  val digest = newSha256()
  val buffer = ByteArray(MIB)
  context.contentResolver.openInputStream(uri)!!.use { input ->
    while (true) {
      val read = input.read(buffer)
      if (read < 0) break
      digest.update(buffer, 0, read)
    }
  }
  return digest.digest().toHex()
}

fun megabytesPerSecond(bytes: Long, nanos: Long): Double = bytes / MIB.toDouble() / (nanos / 1e9)

fun report(line: String) {
  Log.i(TEST_TAG, line)
  InstrumentationRegistry.getInstrumentation().sendStatus(0, android.os.Bundle().apply { putString("stream", "$line\n") })
}

/** Builds the start request JavaScript would send after `file.offer` / `file.pull`. */
fun startFrom(offer: JSONObject, direction: Direction, name: String, size: Long, sourceUri: String? = null, connections: Int = 4, pin: String? = null) =
  TransferStart(
    direction = direction,
    transferId = offer.getString("transferId"),
    address = AgentAddress("10.0.2.2", offer.getInt("port"), pin ?: Harness.pinHex(offer)),
    token = offer.getString("token"),
    chunkSize = CHUNK_SIZE,
    connections = connections,
    name = name,
    size = size,
    sourceUri = sourceUri,
  )
