import Foundation

/// A job's control state, shared by its worker threads and the manager: whether it must halt, and
/// its current bearer token. One condition guards both, so a worker waiting for a token or
/// sleeping through a backoff wakes as soon as the job is paused or cancelled.
final class JobControl {
  private enum Halt {
    case stop(StopReason)
    /// A sibling worker failed for good: the others stop taking requests.
    case abort
  }

  private let condition = NSCondition()
  private var halt: Halt?
  private var heldToken: String?
  private let onNeedsToken: () -> Void

  /// `onNeedsToken` runs (outside the lock) each time the job finds itself without a usable token.
  init(token: String?, onNeedsToken: @escaping () -> Void) {
    self.heldToken = token
    self.onNeedsToken = onNeedsToken
  }

  var stopReason: StopReason? {
    condition.withLock {
      if case .stop(let reason) = halt { return reason }
      return nil
    }
  }

  /// True once the job has been stopped or a sibling worker aborted.
  var isHalted: Bool { condition.withLock { halt != nil } }

  /// Throws once the job has been told to halt.
  func check() throws {
    try condition.withLock { try throwIfHalted() }
  }

  func stop(_ reason: StopReason) { setHalt(.stop(reason)) }

  /// Records a stop reason only if the job has not already halted (e.g., network loss during retries
  /// should never overwrite a sibling's failure, pause, or cancel).
  func stopIfRunning(_ reason: StopReason) {
    condition.withLock {
      if halt == nil { halt = .stop(reason) }
      condition.broadcast()
    }
  }

  func abort() {
    condition.withLock {
      if halt == nil { halt = .abort }
      condition.broadcast()
    }
  }

  /// Waits `seconds`, or less if the job halts meanwhile (then throws).
  func sleep(_ seconds: TimeInterval) throws {
    let deadline = Date(timeIntervalSinceNow: seconds)
    try condition.withLock {
      while halt == nil, condition.wait(until: deadline) {}
      try throwIfHalted()
    }
  }

  /// The token to send; waits while there is none (the app is fetching one over the link).
  func currentToken() throws -> String {
    try condition.withLock {
      while heldToken == nil, halt == nil { condition.wait() }
      try throwIfHalted()
      return heldToken!
    }
  }

  /// The agent refused `used`. Unless another worker already swapped it, it is dropped and the app
  /// is asked for a fresh one.
  func tokenRefused(_ used: String) {
    let isCurrent = condition.withLock {
      guard heldToken == used else { return false }
      heldToken = nil
      return true
    }
    if isCurrent { onNeedsToken() }
  }

  /// The token the job holds, if any: kept by the manager so a paused job can resume without
  /// asking for a new one.
  var token: String? { condition.withLock { heldToken } }

  func provide(_ fresh: String) {
    condition.withLock {
      heldToken = fresh
      condition.broadcast()
    }
  }

  private func setHalt(_ new: Halt) {
    condition.withLock {
      // Cancel overrides any pause or abort so a cancelling transfer cleans up and never
      // auto-resumes; a pause overrides an abort so it is reported as paused.
      switch (halt, new) {
      case (.stop(.cancel), _): break
      case (_, .stop(.cancel)): halt = new
      case (.stop, _): break
      default: halt = new
      }
      condition.broadcast()
    }
  }

  private func throwIfHalted() throws {
    switch halt {
    case .stop(let reason): throw JobStopped(reason: reason)
    case .abort: throw WorkerAborted()
    case nil: return
    }
  }
}

/// Thrown in a worker whose sibling failed; the sibling's error is the one reported.
struct WorkerAborted: Error {}
