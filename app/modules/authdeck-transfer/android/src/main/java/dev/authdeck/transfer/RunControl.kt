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

  /** The agent's endpoint changed mid-run: tear down the client and reconnect inside the same job. */
  data object EndpointChanged : StopReason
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

  /** Called with the token the agent refused; drops it and waits for a different one once JavaScript provides it. */
  fun replace(refused: String, stop: StopSignal, maxWaitMs: Long): String = awaitOtherThan(refused, stop, maxWaitMs)

  val hasToken: Boolean get() = lock.withLock { token != null }

  fun provide(newToken: String) = lock.withLock {
    token = newToken
    hasAsked = false
    changed.signalAll()
  }

  /** Clears a pending token prompt after a run stops without getting a fresh token. */
  fun resetPrompt() = lock.withLock {
    if (token == null) hasAsked = false
  }

  /** Wakes waiters so they see a stop. */
  fun wake() = lock.withLock { changed.signalAll() }

  private fun awaitOtherThan(refused: String?, stop: StopSignal, maxWaitMs: Long): String {
    val shouldAsk = lock.withLock {
      usable(refused)?.let { return it }
      if (refused != null && token == refused) token = null
      val first = !hasAsked
      hasAsked = true
      first
    }
    if (shouldAsk) onNeedsToken()
    val result: String? = lock.withLock {
      var remainingNs = TimeUnit.MILLISECONDS.toNanos(maxWaitMs)
      var found = usable(refused)
      while (found == null) {
        stop.throwIfStopped()
        if (remainingNs <= 0) return@withLock null
        remainingNs = changed.awaitNanos(remainingNs)
        found = usable(refused)
      }
      found
    }
    if (result != null) {
      stop.throwIfStopped()
      return result
    }
    stop.stop(StopReason.TokenTimedOut)
    throw RunStopped(stop.reason ?: StopReason.TokenTimedOut)
  }

  private fun usable(refused: String?): String? = token?.takeIf { it != refused }
}

/** Set to stop a run; sleeps in the run wake up at once. */
class StopSignal(private val onStop: () -> Unit = {}) {
  private val lock = Object()

  @Volatile var reason: StopReason? = null
    private set

  val isStopped: Boolean get() = reason != null

  /**
   * Stops the run with [why]. [StopReason.Cancelled] overrides any earlier non-cancel reason,
   * and [StopReason.Paused] overrides [StopReason.EndpointChanged]; otherwise the first reason wins.
   */
  fun stop(why: StopReason): Boolean {
    synchronized(lock) {
      val current = reason
      val canOverride = current == null ||
        (why == StopReason.Cancelled && current != StopReason.Cancelled) ||
        (why is StopReason.Paused && current == StopReason.EndpointChanged)
      if (!canOverride) return false
      reason = why
      lock.notifyAll()
    }
    onStop()
    return true
  }

  /** Clears [StopReason.EndpointChanged] once the old client has torn down; false if a real stop superseded it. */
  fun clearEndpointChange(): Boolean = synchronized(lock) {
    if (reason != StopReason.EndpointChanged) return false
    reason = null
    true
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
