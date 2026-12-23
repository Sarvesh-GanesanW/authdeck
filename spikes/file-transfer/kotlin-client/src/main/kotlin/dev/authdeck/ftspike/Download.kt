package dev.authdeck.ftspike

import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardOpenOption.CREATE
import java.nio.file.StandardOpenOption.READ
import java.nio.file.StandardOpenOption.WRITE
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

private const val MAX_VERIFY_ROUNDS = 3
private const val MAX_COLLISION_SUFFIX = 9999

/**
 * What the receiver keeps between runs: which chunks are on disk, with our hash of each.
 * Saved after every chunk, next to the `.part`.
 */
class DownloadState(private val file: Path, val transferId: String, val size: Long, val chunkSize: Int, val chunkSha256: MutableMap<Int, String>) {
    @Synchronized fun markDone(index: Int, sha256: String) {
        chunkSha256[index] = sha256
        save()
    }

    @Synchronized fun forget(indices: Collection<Int>) {
        indices.forEach { chunkSha256.remove(it) }
        save()
    }

    @Synchronized fun save() {
        val json = JSONObject().put("transferId", transferId).put("size", size).put("chunkSize", chunkSize)
            .put("chunks", JSONObject(chunkSha256.mapKeys { it.key.toString() }))
        val staging = file.resolveSibling("${file.fileName}.tmp")
        Files.writeString(staging, json.toString())
        Files.move(staging, file, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE)
    }

    companion object {
        fun load(file: Path): DownloadState? {
            if (!Files.exists(file)) return null
            val json = JSONObject(Files.readString(file))
            val chunks = json.getJSONObject("chunks")
            val done = chunks.keySet().associate { it.toInt() to chunks.getString(it) }.toMutableMap()
            return DownloadState(file, json.getString("transferId"), json.getLong("size"), json.getInt("chunkSize"), done)
        }
    }
}

fun candidateName(name: String, attempt: Int): String {
    if (attempt == 0) return name
    val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
    return "${name.substring(0, dot)} ($attempt)${name.substring(dot)}"
}

/** Links the finished `.part` to the first free "name", "name (1).ext", …: never replaces a file. */
fun placeWithoutOverwrite(part: Path, folder: Path, name: String): Path {
    for (attempt in 0..MAX_COLLISION_SUFFIX) {
        val target = folder.resolve(candidateName(name, attempt))
        try {
            Files.createLink(target, part)
        } catch (taken: FileAlreadyExistsException) {
            continue
        }
        Files.delete(part)
        return target
    }
    throw IOException("Every name from \"$name\" to \"${candidateName(name, MAX_COLLISION_SUFFIX)}\" is taken in $folder.")
}

class Downloader(private val session: TransferSession, private val state: DownloadState, private val part: Path, private val parallel: Int) {
    fun run(folder: Path, name: String): Path {
        FileChannel.open(part, CREATE, READ, WRITE).use { channel ->
            // Sparse preallocation: writing the last byte sets the length without touching the rest.
            if (state.size > 0 && channel.size() < state.size) channel.write(ByteBuffer.allocate(1), state.size - 1)
            var pending = (0 until chunkCount(state.size, state.chunkSize)).filterNot { it in state.chunkSha256 }
            repeat(MAX_VERIFY_ROUNDS) {
                receiveAll(channel, pending)
                pending = chunksTheyHashedDifferently()
                if (pending.isEmpty()) {
                    channel.force(true)
                    if (channel.size() != state.size) throw IOException("The received file is ${channel.size()} bytes, not ${state.size}.")
                    session.finish(JSONObject())
                    return placeWithoutOverwrite(part, folder, name)
                }
                session.stats.corruptChunks += pending.size
                state.forget(pending)
            }
        }
        throw FatalTransferError("Chunks still differ from the agent's after $MAX_VERIFY_ROUNDS rounds.")
    }

    /** The agent hashed each chunk as it read it for sending; compare with ours of what arrived. */
    private fun chunksTheyHashedDifferently(): List<Int> {
        val chunks = session.status().getJSONArray("chunks")
        val theirs = (0 until chunks.length()).associate { chunks.getJSONObject(it).getInt("index") to chunks.getJSONObject(it).getString("sha256") }
        return (0 until chunkCount(state.size, state.chunkSize)).filter { theirs[it] == null || theirs[it] != state.chunkSha256[it] }
    }

    private fun receiveAll(channel: FileChannel, indices: List<Int>) {
        val queue = ConcurrentLinkedQueue(indices)
        val workers = Executors.newFixedThreadPool(parallel)
        val failures = ConcurrentLinkedQueue<Throwable>()
        repeat(parallel) {
            workers.execute {
                try {
                    while (failures.isEmpty()) receiveChunk(channel, queue.poll() ?: break)
                } catch (error: Throwable) {
                    failures.add(error)
                }
            }
        }
        workers.shutdown()
        workers.awaitTermination(1, TimeUnit.DAYS)
        failures.firstOrNull()?.let { throw it }
    }

    /** One Range request, streamed from the socket into the `.part` at the chunk's offset, hashed on the way. */
    private fun receiveChunk(channel: FileChannel, index: Int) {
        val offset = index.toLong() * state.chunkSize
        val length = chunkLength(state.size, state.chunkSize, index)
        session.withRetries("chunk $index") {
            val request = session.authorized("/data").header("Range", "bytes=$offset-${offset + length - 1}").get().build()
            val sha256 = session.execute(request) { response ->
                val digest = sha256()
                val source = response.body!!.source()
                val buffer = ByteArray(IO_BUFFER_BYTES)
                var received = 0
                while (received < length) {
                    val read = source.read(buffer, 0, minOf(buffer.size, length - received))
                    if (read < 0) throw IOException("Chunk $index ended after $received of $length bytes.")
                    digest.update(buffer, 0, read)
                    channel.write(ByteBuffer.wrap(buffer, 0, read), offset + received)
                    received += read
                }
                hex(digest.digest())
            }
            channel.force(false)
            state.markDone(index, sha256)
            session.stats.chunksMoved.incrementAndGet()
        }
    }
}
