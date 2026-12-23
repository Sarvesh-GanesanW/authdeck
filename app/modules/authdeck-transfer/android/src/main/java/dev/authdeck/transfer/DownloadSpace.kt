package dev.authdeck.transfer

/** Kept free on the phone beyond every open download's remaining bytes, like the agent's reserve. */
const val DOWNLOAD_SPACE_RESERVE_BYTES = 256L * 1024 * 1024

private const val BYTES_PER_MIB = 1024L * 1024

/** The bytes [transfer] still has to write to the phone: what is not yet done. */
fun remainingBytes(transfer: StoredTransfer): Long = (transfer.size - transfer.bytesDone).coerceAtLeast(0)

/** A download that is running, paused or waiting for a token: its remaining bytes are spoken for. */
fun isOpenDownload(transfer: StoredTransfer): Boolean =
  transfer.direction == Direction.DOWNLOAD && !transfer.state.isFinal

/**
 * Admits downloads only while the phone has room for all of them. A download's target fills as
 * chunks arrive (a pending MediaStore item, or a file), so free space alone does not show what
 * other open downloads will still write; [admit] counts it. The check and the caller's
 * registration run under one lock, so two starts can never both pass on the same free bytes.
 */
class DownloadSpace(private val freeBytes: () -> Long) {
  private val lock = Any()

  /**
   * Runs [register] (which makes [candidate] an open download) only if the free space covers its
   * remaining bytes, every other open download's in [transfers], and the reserve. Fails with
   * `insufficient_space`, without running [register], otherwise.
   */
  fun <T> admit(candidate: StoredTransfer, transfers: () -> List<StoredTransfer>, register: () -> T): T =
    synchronized(lock) {
      val others = transfers().filter { isOpenDownload(it) && it.transferId != candidate.transferId }.sumOf(::remainingBytes)
      val needed = remainingBytes(candidate) + others + DOWNLOAD_SPACE_RESERVE_BYTES
      val free = freeBytes()
      if (free < needed) throw insufficientSpace(needed, free, others)
      register()
    }

  private fun insufficientSpace(needed: Long, free: Long, others: Long): TransferFailure {
    val othersNote = if (others > 0) ", counting ${mib(others)} MB other downloads still need" else ""
    return TransferFailure(
      TransferErrorCode.INSUFFICIENT_SPACE,
      "The phone needs ${mib(needed)} MB free for this file$othersNote, and has ${mib(free)} MB. Free some space, or finish or cancel other downloads, and try again.",
    )
  }

  private fun mib(bytes: Long): Long = bytes / BYTES_PER_MIB
}
