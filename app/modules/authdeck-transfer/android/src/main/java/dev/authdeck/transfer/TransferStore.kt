package dev.authdeck.transfer

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import org.json.JSONObject

/**
 * Everything native keeps about one transfer, on disk, so `listTransfers` and resume survive the
 * process being killed. The token is never stored: it lives in memory only, and after a restart
 * JavaScript provides a fresh one (`waiting-token`).
 */
data class StoredTransfer(
  val transferId: String,
  val direction: Direction,
  val name: String,
  val size: Long,
  val chunkSize: Int,
  val connections: Int,
  val host: String,
  val port: Int,
  val spkiSha256: String,
  val state: TransferState,
  val bytesDone: Long = 0,
  val updatedAt: Long = 0,
  /** Upload: what is read (a `content://` or `file://` URI). */
  val sourceUri: String? = null,
  /** Upload: when [sourceUri] was last changed, as the phone said when its first chunk was sent. */
  val sourceModifiedAt: Long? = null,
  /** Upload: this app holds a lasting read grant on [sourceUri] (see [SourceGrants]). */
  val holdsReadGrant: Boolean = false,
  /** Download: where the bytes are written while it runs (a pending MediaStore item, or a file). */
  val targetUri: String? = null,
  val savedUri: String? = null,
  val savedName: String? = null,
  val error: TransferErrorCode? = null,
  /** Chunks known to be done, with our SHA-256 of each: received (download) or confirmed by the agent (upload). */
  val chunkSha256: Map<Int, String> = emptyMap(),
) {
  val plan: ChunkPlan get() = ChunkPlan(size, chunkSize)
  val address: AgentAddress get() = AgentAddress(host, port, spkiSha256)

  /** Download: the finished file, once it is in its place. */
  val saved: SavedFile? get() = savedUri?.let { SavedFile(it, savedName ?: name) }
}

/**
 * One JSON file per transfer in [directory], replaced atomically on every save. Only the app's one
 * store writes there, so it reads them once and then answers from memory: every file that starts or
 * ends looks through all of them, and there are hundreds. Thread-safe.
 */
class TransferStore(private val directory: File, private val clock: () -> Long = System::currentTimeMillis) {
  private val lock = Any()
  private val records by lazy(LazyThreadSafetyMode.NONE) { readAll() }

  fun get(transferId: String): StoredTransfer? = synchronized(lock) { records[transferId] }

  fun all(): List<StoredTransfer> = synchronized(lock) { records.values.sortedBy { it.updatedAt } }

  /** Saves [transfer], stamping `updatedAt`, and returns what was saved. Throws if the disk doesn't take it. */
  fun put(transfer: StoredTransfer): StoredTransfer = synchronized(lock) {
    val stamped = transfer.copy(updatedAt = clock())
    writeAtomically(fileFor(stamped.transferId), encode(stamped).toString())
    records[stamped.transferId] = stamped
    stamped
  }

  /**
   * Applies [change] to the stored transfer and saves it; null if there is none. On a phone too full
   * to save it the change still holds, and the next one that can be saved carries it along: a file
   * that ended has to be over, whatever the disk says. A restart before that finds the older record,
   * from which the transfer goes on.
   */
  fun update(transferId: String, change: (StoredTransfer) -> StoredTransfer): StoredTransfer? = synchronized(lock) {
    val changed = change(get(transferId) ?: return null).copy(updatedAt = clock())
    records[transferId] = changed
    try {
      writeAtomically(fileFor(transferId), encode(changed).toString())
    } catch (unsaved: IOException) {
      // Kept in memory.
    }
    changed
  }

  fun delete(transferId: String): Boolean = synchronized(lock) {
    val file = fileFor(transferId)
    val deleted = file.delete()
    if (deleted || !file.exists()) records.remove(transferId)
    deleted
  }

  private fun fileFor(transferId: String): File {
    require(TransferLimits.isTransferId(transferId)) { "not a transfer id" }
    return File(directory, "$transferId$RECORD_SUFFIX")
  }

  private fun readAll(): MutableMap<String, StoredTransfer> {
    val files = directory.listFiles { file -> file.name.endsWith(RECORD_SUFFIX) }.orEmpty()
    return files.mapNotNull(::readOrNull).associateByTo(mutableMapOf()) { it.transferId }
  }

  /** A record a crash left half-written cannot exist (writes are atomic); one from a newer version may. */
  private fun readOrNull(file: File): StoredTransfer? =
    try {
      decode(JSONObject(file.readText()))
    } catch (unreadable: Exception) {
      null
    }

  private fun writeAtomically(target: File, text: String) {
    directory.mkdirs()
    val staging = File(directory, "${target.name}.tmp")
    FileOutputStream(staging).use { out ->
      out.write(text.toByteArray(Charsets.UTF_8))
      out.fd.sync()
    }
    if (!staging.renameTo(target)) throw IOException("Could not save the transfer state in $directory.")
  }

  private companion object {
    const val RECORD_SUFFIX = ".json"

    fun encode(transfer: StoredTransfer): JSONObject {
      val chunks = JSONObject()
      transfer.chunkSha256.forEach { (index, sha256) -> chunks.put(index.toString(), sha256) }
      return JSONObject()
        .put("transferId", transfer.transferId)
        .put("direction", transfer.direction.wire)
        .put("name", transfer.name)
        .put("size", transfer.size)
        .put("chunkSize", transfer.chunkSize)
        .put("connections", transfer.connections)
        .put("host", transfer.host)
        .put("port", transfer.port)
        .put("spkiSha256", transfer.spkiSha256)
        .put("state", transfer.state.wire)
        .put("bytesDone", transfer.bytesDone)
        .put("updatedAt", transfer.updatedAt)
        .putOpt("sourceUri", transfer.sourceUri)
        .putOpt("sourceModifiedAt", transfer.sourceModifiedAt)
        .put("holdsReadGrant", transfer.holdsReadGrant)
        .putOpt("targetUri", transfer.targetUri)
        .putOpt("savedUri", transfer.savedUri)
        .putOpt("savedName", transfer.savedName)
        .putOpt("error", transfer.error?.wire)
        .put("chunks", chunks)
    }

    fun decode(json: JSONObject): StoredTransfer {
      val chunks = json.getJSONObject("chunks")
      return StoredTransfer(
        transferId = json.getString("transferId"),
        direction = Direction.fromWire(json.getString("direction")),
        name = json.getString("name"),
        size = json.getLong("size"),
        chunkSize = json.getInt("chunkSize"),
        connections = json.getInt("connections"),
        host = json.getString("host"),
        port = json.getInt("port"),
        spkiSha256 = json.getString("spkiSha256"),
        state = TransferState.fromWire(json.getString("state")),
        bytesDone = json.getLong("bytesDone"),
        updatedAt = json.getLong("updatedAt"),
        sourceUri = json.optStringOrNull("sourceUri"),
        sourceModifiedAt = if (json.has("sourceModifiedAt")) json.getLong("sourceModifiedAt") else null,
        holdsReadGrant = json.optBoolean("holdsReadGrant", false),
        targetUri = json.optStringOrNull("targetUri"),
        savedUri = json.optStringOrNull("savedUri"),
        savedName = json.optStringOrNull("savedName"),
        error = json.optStringOrNull("error")?.let(TransferErrorCode::fromWire),
        chunkSha256 = chunks.keys().asSequence().associate { it.toInt() to chunks.getString(it) },
      )
    }

    fun JSONObject.optStringOrNull(key: String): String? = if (has(key) && !isNull(key)) getString(key) else null
  }
}
