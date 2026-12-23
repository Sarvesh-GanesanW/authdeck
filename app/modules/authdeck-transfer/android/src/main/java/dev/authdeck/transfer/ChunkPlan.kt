package dev.authdeck.transfer

/**
 * How a file is cut into chunks: chunk `i` covers bytes `[i·chunkSize, min((i+1)·chunkSize, size))`.
 * The agent checks the same arithmetic (docs/file-transfer.md, the transfer port table).
 */
data class ChunkPlan(val size: Long, val chunkSize: Int) {
  init {
    require(size >= 0) { "size must not be negative" }
    require(chunkSize > 0) { "chunkSize must be positive" }
  }

  val chunkCount: Int get() = ((size + chunkSize - 1) / chunkSize).toInt()

  fun offset(index: Int): Long = index.toLong() * chunkSize

  fun length(index: Int): Int {
    requireIndex(index)
    return minOf(chunkSize.toLong(), size - offset(index)).toInt()
  }

  /** The `Range` header value that asks for exactly chunk [index]. */
  fun rangeHeader(index: Int): String = "bytes=${offset(index)}-${offset(index) + length(index) - 1}"

  /** Chunks not in [done], in order. */
  fun missing(done: Set<Int>): List<Int> = (0 until chunkCount).filterNot { it in done }

  /** Bytes covered by the chunks in [done]. */
  fun bytesIn(done: Set<Int>): Long = done.sumOf { length(it).toLong() }

  private fun requireIndex(index: Int) {
    require(index in 0 until chunkCount) { "chunk $index is outside 0 until $chunkCount" }
  }
}

/** Input limits shared by the module's validation and the tests. */
object TransferLimits {
  const val MIB = 1024 * 1024
  const val MIN_CHUNK_SIZE = 1 * MIB
  const val MAX_CHUNK_SIZE = 64 * MIB
  const val MIN_CONNECTIONS = 1
  const val MAX_CONNECTIONS = 8

  /** The agent refuses files over 1 TiB, so a larger size is a typo. */
  const val MAX_FILE_SIZE = 1L shl 40

  private val TRANSFER_ID = Regex("^[0-9a-f]{32}$")
  private val SPKI_SHA256_HEX = Regex("^[0-9a-f]{64}$")
  private val TOKEN = Regex("^ft1_[A-Za-z0-9_-]{16,128}$")

  fun isTransferId(value: String): Boolean = TRANSFER_ID.matches(value)

  fun isPin(value: String): Boolean = SPKI_SHA256_HEX.matches(value)

  fun isToken(value: String): Boolean = TOKEN.matches(value)

  fun isPort(value: Int): Boolean = value in 1..65535
}
