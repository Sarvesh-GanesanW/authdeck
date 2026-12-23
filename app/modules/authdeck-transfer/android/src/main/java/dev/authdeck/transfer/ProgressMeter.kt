package dev.authdeck.transfer

/**
 * Throttles progress reports and measures speed over the last few seconds, so a run that calls
 * it for every 256 KiB does not flood the JS bridge or the notification shade.
 */
class ProgressMeter(
  private val emitEveryMs: Long = 250,
  private val windowMs: Long = 3_000,
) {
  private data class Sample(val atMs: Long, val bytes: Long)

  private val samples = ArrayDeque<Sample>()
  private var lastEmitMs = Long.MIN_VALUE / 2

  /** Records [bytesDone] at [nowMs]; true when this sample should be reported. */
  @Synchronized
  fun record(nowMs: Long, bytesDone: Long): Boolean {
    samples.addLast(Sample(nowMs, bytesDone))
    while (samples.size > 2 && samples.first().atMs < nowMs - windowMs) samples.removeFirst()
    if (nowMs - lastEmitMs < emitEveryMs) return false
    lastEmitMs = nowMs
    return true
  }

  /** Bytes per second across the window; 0 until two samples are far enough apart. */
  @Synchronized
  fun bytesPerSecond(): Long {
    val first = samples.firstOrNull() ?: return 0
    val last = samples.last()
    val elapsedMs = last.atMs - first.atMs
    if (elapsedMs <= 0) return 0
    return ((last.bytes - first.bytes).coerceAtLeast(0) * MS_PER_SECOND) / elapsedMs
  }

  private companion object {
    const val MS_PER_SECOND = 1000L
  }
}
