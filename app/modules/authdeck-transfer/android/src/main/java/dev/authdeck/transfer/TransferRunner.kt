package dev.authdeck.transfer

import java.io.IOException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** Finish (upload) or verify (download) rounds before chunks that keep disagreeing end the transfer. */
private const val MAX_RESEND_ROUNDS = 3

/** What the run reports while it works; the manager persists and forwards it. */
interface RunHooks {
  /** The file an upload reads is the one it began with; [modifiedAt] is when it was last changed. */
  fun onSourceChecked(modifiedAt: Long)

  /** Bytes moved so far, counting chunks in flight; called often, so throttle downstream. */
  fun onProgress(bytesDone: Long)

  /** A chunk is durable on the receiver, with our SHA-256 of it. */
  fun onChunkDone(index: Int, sha256: String)

  /** These chunks are no longer done: the agent disagreed and they are moved again. */
  fun onChunksReset(indices: List<Int>)
}

/** The agent asked for these chunks again (409 `chunks_missing` or `chunk_mismatch`). */
private class ResendRequested(val chunks: List<Int>) : IOException("The computer asked for chunks again.")

/** Our hash and the agent's of an uploaded chunk differ: send it again. */
private class ChunkArrivedDifferent(index: Int) : IOException("Chunk $index arrived different from what was sent.")

/** Another worker ended the run; this one stops quietly. */
private class SiblingFailed : Exception()

/**
 * The chunk loop for one transfer: [TransferRecord.connections] workers move chunks in parallel,
 * each chunk hashed in the same pass that moves it, retried with [policy] backoff. The receiver's
 * chunk state is saved after every chunk (through [hooks]), so a killed run resumes where it was.
 */
class TransferRunner(
  private val transfer: StoredTransfer,
  private val api: AgentApi,
  private val tokens: TokenGate,
  private val stop: StopSignal,
  private val hooks: RunHooks,
  private val policy: RetryPolicy = RetryPolicy(),
  private val tokenWaitMs: Long = DEFAULT_TOKEN_WAIT_MS,
) {
  private val plan = transfer.plan
  private val progress = AtomicLong()
  private val aborted = AtomicBoolean(false)

  /** Sends the file and returns the name the agent saved it under. */
  fun upload(source: ByteSource): String {
    val status = withRetries("status") { api.status(it) }
    checkSamePlan(status)
    val validStatusChunks = status.chunkSha256.filterKeys { it in 0 until plan.chunkCount }
    val confirmed = ConcurrentHashMap(transfer.chunkSha256.filterKeys { it in validStatusChunks })
    val openedAt = source.modifiedAt
    if (transfer.sourceModifiedAt != null && transfer.sourceModifiedAt != openedAt) checkStillSame(source, confirmed)
    hooks.onSourceChecked(openedAt)
    var pending = plan.missing(validStatusChunks.keys)
    setProgress(plan.bytesIn(validStatusChunks.keys))
    repeat(MAX_RESEND_ROUNDS) {
      runParallel(pending) { index -> sendChunk(source, index, confirmed) }
      // Chunks an earlier run sent but never saw confirmed are hashed here: the only re-read.
      val manifest = (0 until plan.chunkCount).map { index ->
        confirmed.getOrPut(index) { hashAgain(source, index) }
      }
      if (source.modifiedAt != openedAt) checkStillSame(source, confirmed)
      try {
        return withRetries("finish") { api.finishUpload(it, manifest) }
      } catch (resend: ResendRequested) {
        pending = resend.chunks.asSequence().filter { it in 0 until plan.chunkCount }.distinct().toList()
        if (pending.isEmpty()) {
          throw TransferFailure(TransferErrorCode.CHUNK_MISMATCH, "The computer kept disagreeing about the file's chunks. Send it again.")
        }
        pending.forEach(confirmed::remove)
        hooks.onChunksReset(pending)
        setProgress(plan.bytesIn(confirmed.keys))
      }
    }
    throw TransferFailure(TransferErrorCode.CHUNK_MISMATCH, "The computer kept disagreeing about the file's chunks. Send it again.")
  }

  /**
   * The file was written to since its first chunk was read, or it is a new copy: every chunk sent has
   * to be in it still. Half of an old file and half of a new one is neither.
   */
  private fun checkStillSame(source: ByteSource, sent: Map<Int, String>) {
    for ((index, sha256) in sent) {
      stop.throwIfStopped()
      if (hashAgain(source, index) != sha256) throw failureOf(TransferErrorCode.SOURCE_CHANGED)
    }
  }

  private fun hashAgain(source: ByteSource, index: Int): String =
    try {
      hashChunk(source, plan, index)
    } catch (error: IOException) {
      throw failureOf((verdictFor(error) as? FailureVerdict.Fatal)?.code ?: TransferErrorCode.SOURCE_UNREADABLE, error)
    }

  private fun failureOf(code: TransferErrorCode, cause: Throwable? = null) = TransferFailure(code, messageFor(code), cause)

  /**
   * Fetches the file into [target], checks every chunk against the agent's hashes, has it saved by
   * [place], and closes the transfer.
   */
  fun download(target: ByteTarget, place: () -> Unit = {}) {
    val received = ConcurrentHashMap(transfer.chunkSha256.filterKeys { it in 0 until plan.chunkCount })
    var pending = plan.missing(received.keys)
    setProgress(plan.bytesIn(received.keys))
    repeat(MAX_RESEND_ROUNDS) {
      runParallel(pending) { index -> receiveChunk(target, index, received) }
      val status = withRetries("status") { api.status(it) }
      checkSamePlan(status)
      pending = (0 until plan.chunkCount).filter { status.chunkSha256[it] != received[it] }
      if (pending.isEmpty()) {
        checkComplete(target)
        stop.throwIfStopped()
        place()
        closeDownload()
        return
      }
      pending.forEach(received::remove)
      hooks.onChunksReset(pending)
      setProgress(plan.bytesIn(received.keys))
    }
    throw TransferFailure(TransferErrorCode.CHUNK_MISMATCH, "The file kept arriving different from the computer's copy. Try again.")
  }

  /**
   * Tells the agent that the download is complete. The file is checked and saved by now, so it counts
   * also when the agent can't be told: because the run was stopped or the connection is gone, or
   * because the agent closed the transfer already and only its answer got lost. What it never hears
   * the end of, it drops by itself.
   */
  private fun closeDownload() {
    try {
      withRetries("finish") { token ->
        try {
          api.finishDownload(token)
        } catch (refusal: AgentRefusal) {
          val verdict = verdictFor(refusal)
          if (verdict == FailureVerdict.Retry || verdict == FailureVerdict.Busy) throw refusal
        }
      }
    } catch (unheard: TransferFailure) {
      // Tried as often as the policy allows.
    } catch (stopped: RunStopped) {
      // Too late for a pause or a cancel: the file is here.
    }
  }

  private fun sendChunk(source: ByteSource, index: Int, confirmed: MutableMap<Int, String>) =
    withRetries("chunk $index") { token ->
      val digest = newSha256()
      trackingBytes { count ->
        val body = HashingChunkBody(source, plan.offset(index), plan.length(index), digest, count)
        val theirs = api.putChunk(token, index, body)
        val ours = digest.digest().toHex()
        if (theirs != ours) throw ChunkArrivedDifferent(index)
        confirmed[index] = ours
        hooks.onChunkDone(index, ours)
      }
    }

  private fun receiveChunk(target: ByteTarget, index: Int, received: MutableMap<Int, String>) =
    withRetries("chunk $index") { token ->
      val digest = newSha256()
      trackingBytes { count ->
        var written = 0L
        api.getChunk(token, plan, index) { buffer, length ->
          writeTarget { target.write(plan.offset(index) + written, buffer, length) }
          digest.update(buffer, 0, length)
          written += length
          count(length)
        }
        writeTarget { target.flush() }
        val sha256 = digest.digest().toHex()
        received[index] = sha256
        hooks.onChunkDone(index, sha256)
      }
    }

  /** Runs [move], counting its bytes into progress, and takes them back out if it fails. */
  private fun trackingBytes(move: (count: (Int) -> Unit) -> Unit) {
    var moved = 0L
    try {
      move { length ->
        moved += length
        val current = progress.addAndGet(length.toLong())
        if (!stop.isStopped && !aborted.get()) hooks.onProgress(current)
      }
    } catch (failure: Throwable) {
      val current = progress.addAndGet(-moved)
      if (!stop.isStopped && !aborted.get()) hooks.onProgress(current)
      throw failure
    }
  }

  private fun setProgress(bytes: Long) {
    progress.set(bytes)
    if (!stop.isStopped && !aborted.get()) hooks.onProgress(bytes)
  }

  private fun writeTarget(write: () -> Unit) {
    try {
      write()
    } catch (error: IOException) {
      throw TargetWriteException(isDiskFull = error.message.orEmpty().contains("ENOSPC"), cause = error)
    }
  }

  private fun checkSamePlan(status: AgentStatus) {
    if (status.size != plan.size || status.chunkSize != plan.chunkSize) {
      throw TransferFailure(TransferErrorCode.INTERNAL, "The computer describes this transfer differently than when it started. Start it again.")
    }
  }

  private fun checkComplete(target: ByteTarget) {
    val size = target.size()
    if (size != plan.size) {
      throw TransferFailure(TransferErrorCode.INTERNAL, "The received file is $size bytes, not ${plan.size}. Start the download again.")
    }
  }

  /** Moves [indices] over up to `connections` workers; the first failure stops the others. */
  private fun runParallel(indices: List<Int>, move: (Int) -> Unit) {
    if (indices.isEmpty()) return
    val queue = ConcurrentLinkedQueue(indices)
    val failure = AtomicReference<Throwable?>()
    val workers = (0 until minOf(transfer.connections, indices.size)).map { worker ->
      thread(name = "authdeck-transfer-$worker") {
        try {
          while (failure.get() == null) move(queue.poll() ?: break)
        } catch (error: Throwable) {
          if (failure.compareAndSet(null, error)) abortSiblings()
        }
      }
    }
    workers.forEach(Thread::join)
    failure.get()?.let { throw it }
  }

  private fun abortSiblings() {
    aborted.set(true)
    api.cancelAll()
    tokens.wake()
  }

  /**
   * Runs [call] with the current token until it succeeds or retrying cannot help: network
   * failures and 5xx back off per [policy]; a 503 `too_many_connections` backs off too but spends
   * no attempt; a 401 waits for a new token; the rest end the run.
   */
  private fun <T> withRetries(what: String, call: (token: String) -> T): T {
    var failures = 0
    var busyWaits = 0
    while (true) {
      stop.throwIfStopped()
      if (aborted.get()) throw SiblingFailed()
      val token = tokens.current(stop, tokenWaitMs)
      val error = try {
        return call(token)
      } catch (error: IOException) {
        error
      }
      stop.throwIfStopped()
      if (aborted.get()) throw SiblingFailed()
      when (val verdict = verdictFor(error)) {
        FailureVerdict.Retry -> {
          failures++
          if (!policy.hasAttemptsLeft(failures)) throw exhausted(what, error)
          stop.sleep(policy.delayAfter(failures))
        }
        FailureVerdict.Busy -> {
          busyWaits++
          stop.sleep(policy.delayAfter(busyWaits))
        }
        FailureVerdict.NeedsToken -> {
          failures++
          if (!policy.hasAttemptsLeft(failures)) throw exhausted(what, error)
          tokens.replace(token, stop, tokenWaitMs)
        }
        is FailureVerdict.Resend -> throw ResendRequested(verdict.chunks)
        is FailureVerdict.Fatal -> throw failureOf(verdict.code, error)
      }
    }
  }

  private fun exhausted(what: String, last: IOException): TransferFailure {
    val unreachable = last is ConnectException || last is NoRouteToHostException ||
      last is SocketTimeoutException || last is UnknownHostException
    return if (unreachable) {
      TransferFailure(TransferErrorCode.UNREACHABLE, "Could not reach the computer. Check that it is on and on the same network, then try again.", last)
    } else {
      TransferFailure(TransferErrorCode.TOO_MANY_RETRIES, "The $what kept failing after ${policy.maxAttempts} tries. Try again.", last)
    }
  }

  companion object {
    /** How long a run waits for JavaScript to provide a new token before it parks as `waiting-token`. */
    const val DEFAULT_TOKEN_WAIT_MS = 2 * 60 * 1000L

    fun messageFor(code: TransferErrorCode): String = when (code) {
      TransferErrorCode.PIN_MISMATCH -> "The computer's key does not match the paired one, so nothing was sent. Pair again if the computer was reinstalled."
      TransferErrorCode.NOT_ALLOWED -> "The computer says this transfer belongs to another device."
      TransferErrorCode.TRANSFER_UNKNOWN -> "The computer no longer knows this transfer (it was cancelled or finished elsewhere). Start it again."
      TransferErrorCode.SOURCE_CHANGED -> "The file changed while it was on its way. Start it again."
      TransferErrorCode.INSUFFICIENT_SPACE -> "The computer does not have room for this file. Free some space there and try again."
      TransferErrorCode.DISK_FULL -> "A disk filled up during the transfer. Free some space and try again."
      TransferErrorCode.SOURCE_UNREADABLE -> "The file can no longer be read on this phone. Pick it again."
      else -> "The transfer failed because of a bug in AuthDeck. Try again, and report it if it keeps happening."
    }
  }
}
