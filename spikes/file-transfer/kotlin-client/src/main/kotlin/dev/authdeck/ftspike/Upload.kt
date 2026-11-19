package dev.authdeck.ftspike

import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.Path
import java.nio.file.StandardOpenOption
import java.security.MessageDigest
import java.util.HexFormat
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import okhttp3.MediaType
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody
import okio.BufferedSink
import okio.blackholeSink
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject

const val IO_BUFFER_BYTES = 1024 * 1024
private val OCTET_STREAM = "application/octet-stream".toMediaType()
private const val MAX_FINISH_ROUNDS = 3

fun chunkLength(size: Long, chunkSize: Int, index: Int): Int = minOf(chunkSize.toLong(), size - index.toLong() * chunkSize).toInt()

fun chunkCount(size: Long, chunkSize: Int): Int = ((size + chunkSize - 1) / chunkSize).toInt()

fun sha256(): MessageDigest = MessageDigest.getInstance("SHA-256")

fun hex(bytes: ByteArray): String = HexFormat.of().formatHex(bytes)

/**
 * One chunk of a file as a request body: read from the file at its offset and written to the
 * socket, hashed on the way, in one pass. One-shot, because a second write would hash twice.
 */
class HashingFileRangeBody(
    private val file: Path,
    private val offset: Long,
    private val length: Int,
    private val digest: MessageDigest,
) : RequestBody() {
    override fun contentType(): MediaType = OCTET_STREAM
    override fun contentLength(): Long = length.toLong()
    override fun isOneShot(): Boolean = true

    override fun writeTo(sink: BufferedSink) {
        val buffer = ByteBuffer.allocate(IO_BUFFER_BYTES)
        FileChannel.open(file, StandardOpenOption.READ).use { channel ->
            var position = offset
            var remaining = length
            while (remaining > 0) {
                buffer.clear().limit(minOf(remaining, IO_BUFFER_BYTES))
                val read = channel.read(buffer, position)
                if (read < 0) throw java.io.EOFException("The file got shorter while it was being sent.")
                digest.update(buffer.array(), 0, read)
                sink.write(buffer.array(), 0, read)
                position += read
                remaining -= read
            }
        }
    }
}

/** Hashes one chunk from the local file: only for chunks a previous run sent, whose hash this run never saw. */
fun hashFileRange(file: Path, offset: Long, length: Int): String {
    val digest = sha256()
    HashingFileRangeBody(file, offset, length, digest).writeTo(blackholeSink().buffer())
    return hex(digest.digest())
}

class Uploader(private val session: TransferSession, private val file: Path, private val parallel: Int) {
    private val sentSha256 = ConcurrentHashMap<Int, String>()

    fun run(): JSONObject {
        val status = session.status()
        val size = status.getLong("size")
        val chunkSize = status.getInt("chunkSize")
        val done = doneChunks(status)
        var pending = (0 until chunkCount(size, chunkSize)).filterNot { it in done }
        repeat(MAX_FINISH_ROUNDS) {
            sendAll(pending, size, chunkSize)
            val manifest = JSONArray((0 until chunkCount(size, chunkSize)).map { index ->
                sentSha256[index] ?: hashFileRange(file, index.toLong() * chunkSize, chunkLength(size, chunkSize, index))
            })
            try {
                return session.finish(JSONObject().put("sha256", manifest))
            } catch (error: FatalTransferError) {
                val refusal = error.cause as? AgentRefusal ?: throw error
                if (refusal.status != 409) throw error
                pending = refusal.body.getJSONArray("chunks").map { it as Int }
                pending.forEach { sentSha256.remove(it) }
            }
        }
        throw FatalTransferError("The agent still disagrees about chunks after $MAX_FINISH_ROUNDS rounds.")
    }

    private fun doneChunks(status: JSONObject): Set<Int> {
        val chunks = status.getJSONArray("chunks")
        return (0 until chunks.length()).map { chunks.getJSONObject(it).getInt("index") }.toSet()
    }

    private fun sendAll(indices: List<Int>, size: Long, chunkSize: Int) {
        val queue = ConcurrentLinkedQueue(indices)
        val workers = Executors.newFixedThreadPool(parallel)
        val failures = ConcurrentLinkedQueue<Throwable>()
        repeat(parallel) {
            workers.execute {
                try {
                    while (failures.isEmpty()) sendChunk(queue.poll() ?: break, size, chunkSize)
                } catch (error: Throwable) {
                    failures.add(error)
                }
            }
        }
        workers.shutdown()
        workers.awaitTermination(1, TimeUnit.DAYS)
        failures.firstOrNull()?.let { throw it }
    }

    /** Sends one chunk until the agent's hash of what it wrote equals ours of what we read. */
    private fun sendChunk(index: Int, size: Long, chunkSize: Int) {
        val length = chunkLength(size, chunkSize, index)
        session.withRetries("chunk $index") {
            val digest = sha256()
            val body = HashingFileRangeBody(file, index.toLong() * chunkSize, length, digest)
            val request = session.authorized("/chunks/$index").put(body).build()
            val theirs = session.execute(request) { JSONObject(it.body!!.string()).getString("sha256") }
            val ours = hex(digest.digest())
            if (theirs != ours) {
                session.stats.corruptChunks++
                throw java.io.IOException("Chunk $index arrived different from what was sent; sending it again.")
            }
            sentSha256[index] = ours
            session.stats.chunksMoved.incrementAndGet()
        }
    }
}
