package dev.authdeck.transfer

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Thrown inside the chunk loop when the run was asked to stop (pause, cancel, or the system). */
class RunStopped(val reason: StopReason) : Exception("The transfer was stopped.")

/** Why a run stops before it ends. */
sealed interface StopReason {
  data class Paused(val reason: PauseReason) : StopReason

  data object Cancelled : StopReason

  /** No token came within the wait: the transfer stays `waiting-token` until JavaScript provides one. */
  data object TokenTimedOut : StopReason
}

/**
 * The one-time token a run uses, and the wait for a new one after a 401. Workers that saw the
 * same refused token wait together, and [onNeedsToken] fires once per refused token.
 */
class TokenGate(initial: String?, private val onNeedsToken: () -> Unit) {
  private val lock = ReentrantLock()
  private val changed = lock.newCondition()
  private var token: String? = initial
  private var hasAsked = false

  /** The current token; waits for one if there is none yet. */
  fun current(stop: StopSignal, maxWaitMs: Long): String = awaitOtherThan(null, stop, maxWaitMs)

  /** Called with the token the agent refused; returns a different one once JavaScript provides it. */
  fun replace(refused: String, stop: StopSignal, maxWaitMs: Long): String = awaitOtherThan(refused, stop, maxWaitMs)

  val hasToken: Boolean get() = lock.withLock { token != null }

  fun provide(newToken: String) = lock.withLock {
    token = newToken
    hasAsked = false
    changed.signalAll()
  }

  /** Wakes waiters so they see a stop. */
  fun wake() = lock.withLock { changed.signalAll() }

  private fun awaitOtherThan(refused: String?, stop: StopSignal, maxWaitMs: Long): String {
    val shouldAsk = lock.withLock {
      usable(refused)?.let { return it }
      val first = !hasAsked
      hasAsked = true
      first
    }
    if (shouldAsk) onNeedsToken()
    return lock.withLock {
      var remainingNs = TimeUnit.MILLISECONDS.toNanos(maxWaitMs)
      var found = usable(refused)
      while (found == null) {
        stop.throwIfStopped()
        if (remainingNs <= 0) throw RunStopped(StopReason.TokenTimedOut)
        remainingNs = changed.awaitNanos(remainingNs)
        found = usable(refused)
      }
      found
    }
  }

  private fun usable(refused: String?): String? = token?.takeIf { it != refused }
}

/** Set once to stop a run; sleeps in the run wake up at once. */
class StopSignal(private val onStop: () -> Unit = {}) {
  private val lock = Object()

  @Volatile var reason: StopReason? = null
    private set

  val isStopped: Boolean get() = reason != null

  /** Returns false if the run was already stopping (the first reason wins). */
  fun stop(why: StopReason): Boolean {
    synchronized(lock) {
      if (reason != null) return false
      reason = why
      lock.notifyAll()
    }
    onStop()
    return true
  }

  fun throwIfStopped() {
    reason?.let { throw RunStopped(it) }
  }

  /** Sleeps [ms], or less if the run is stopped meanwhile. */
  fun sleep(ms: Long) {
    val until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(ms)
    synchronized(lock) {
      while (reason == null) {
        val leftMs = TimeUnit.NANOSECONDS.toMillis(until - System.nanoTime())
        if (leftMs <= 0) break
        lock.wait(leftMs)
      }
    }
    throwIfStopped()
  }
}
