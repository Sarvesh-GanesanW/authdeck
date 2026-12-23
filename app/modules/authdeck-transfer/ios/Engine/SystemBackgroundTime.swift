import BackgroundTasks
import Foundation
import UIKit

/// Keeps transfers running while the app is in the background, for as long as iOS allows.
///
/// - iOS 26+: one `BGContinuedProcessingTask` per transfer, submitted when the transfer starts
///   (always from a tap, so the app is in front). The system shows its progress in a Live Activity
///   with a cancel button. Strategy `.fail`: if it can't start now, fall back to the next option.
/// - Before 26, or when that fails: `beginBackgroundTask`, which buys a short time after the app
///   leaves the screen.
///
/// When either runs out (or the person cancels the Live Activity), `onExpired` pauses the transfer
/// with `background-limit`; it carries on when the app is next in front.
///
/// Info.plist needs `BGTaskSchedulerPermittedIdentifiers` with `<bundle id>.transfer.*`.
final class SystemBackgroundTime: BackgroundKeeping {
  var onExpired: ((String) -> Void)?

  private let lock = NSLock()
  private var legacyTasks: [String: UIBackgroundTaskIdentifier] = [:]
  /// Monotonic generation per transfer id so a delayed `beginBackgroundTask` or late expiration
  /// from an ended run can never collide with a freshly restarted run.
  private var legacyGenerations: [String: UInt64] = [:]
  private var nextLegacyGeneration: UInt64 = 0
  /// Transfer id -> its running BGContinuedProcessingTask (typed AnyObject: the class is iOS 26+).
  private var continuedTasks: [String: AnyObject] = [:]
  /// Submitted, but the launch handler hasn't run yet.
  private var submitted: [String: Int64] = [:]
  /// Identifiers with a launch handler; registering one twice kills the app.
  private var registered: Set<String> = []
  private let identifierPrefix: String

  init(bundleIdentifier: String) {
    identifierPrefix = "\(bundleIdentifier).transfer."
  }

  func began(_ transferId: String, name: String, direction: TransferDirection, size: Int64) {
    if #available(iOS 26, *), submitContinued(transferId, name: name, direction: direction, size: size) { return }
    beginLegacy(transferId)
  }

  func progressed(_ transferId: String, bytesDone: Int64) {
    guard #available(iOS 26, *) else { return }
    guard let task = lock.withLock({ continuedTasks[transferId] }) as? BGContinuedProcessingTask else { return }
    task.progress.completedUnitCount = bytesDone
  }

  func ended(_ transferId: String) {
    let (continued, legacy) = lock.withLock { () -> (AnyObject?, UIBackgroundTaskIdentifier?) in
      submitted[transferId] = nil
      legacyGenerations[transferId] = nil
      return (continuedTasks.removeValue(forKey: transferId), legacyTasks.removeValue(forKey: transferId))
    }
    if #available(iOS 26, *), let task = continued as? BGContinuedProcessingTask { task.setTaskCompleted(success: true) }
    if let legacy { DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(legacy) } }
  }

  // iOS 26+ ---------------------------------------------------------------------------------------

  @available(iOS 26, *)
  private func submitContinued(_ transferId: String, name: String, direction: TransferDirection, size: Int64) -> Bool {
    let identifier = identifierPrefix + transferId
    guard register(identifier, transferId: transferId) else { return false }
    let title = direction == .upload ? "Sending \(name)" : "Receiving \(name)"
    let request = BGContinuedProcessingTaskRequest(identifier: identifier, title: title, subtitle: "AuthDeck file transfer")
    request.strategy = .fail
    lock.withLock { submitted[transferId] = size }
    do {
      try BGTaskScheduler.shared.submit(request)
      return true
    } catch {
      lock.withLock { submitted[transferId] = nil }
      transferLog.info("continued processing unavailable for \(logId(transferId), privacy: .public): \((error as NSError).code)")
      return false
    }
  }

  @available(iOS 26, *)
  private func register(_ identifier: String, transferId: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if registered.contains(identifier) { return true }
    let isRegistered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { [weak self] task in
      guard let task = task as? BGContinuedProcessingTask else { return task.setTaskCompleted(success: false) }
      self?.attach(task, transferId: transferId)
    }
    // False when Info.plist lacks the identifier pattern: fall back to beginBackgroundTask.
    if isRegistered { registered.insert(identifier) }
    return isRegistered
  }

  @available(iOS 26, *)
  private func attach(_ task: BGContinuedProcessingTask, transferId: String) {
    let size: Int64? = lock.withLock {
      guard let size = submitted.removeValue(forKey: transferId) else { return nil }
      continuedTasks[transferId] = task
      return size
    }
    // The transfer ended before the system started the task.
    guard let size else { return task.setTaskCompleted(success: true) }
    task.progress.totalUnitCount = max(size, 1)
    task.expirationHandler = { [weak self, weak task] in
      guard let self, let task else { return }
      let wasRunning = self.lock.withLock { () -> Bool in
        guard self.continuedTasks[transferId] === task else { return false }
        self.continuedTasks.removeValue(forKey: transferId)
        return true
      }
      if wasRunning { self.onExpired?(transferId) }
      task.setTaskCompleted(success: false)
    }
  }

  // Before iOS 26 ---------------------------------------------------------------------------------

  private func beginLegacy(_ transferId: String) {
    let generation = lock.withLock { () -> UInt64 in
      nextLegacyGeneration &+= 1
      legacyGenerations[transferId] = nextLegacyGeneration
      return nextLegacyGeneration
    }
    // The keeper lives as long as the process (one engine per process), so strong captures are fine.
    DispatchQueue.main.async {
      guard self.lock.withLock({ self.legacyGenerations[transferId] == generation }) else { return }
      var taskId: UIBackgroundTaskIdentifier = .invalid
      taskId = UIApplication.shared.beginBackgroundTask(withName: "AuthDeck file transfer") {
        self.legacyExpired(transferId, identifier: taskId)
      }
      guard taskId != .invalid else { return }
      let isKept = self.lock.withLock { () -> Bool in
        guard self.legacyGenerations[transferId] == generation, self.legacyTasks[transferId] == nil else { return false }
        self.legacyTasks[transferId] = taskId
        return true
      }
      if !isKept { UIApplication.shared.endBackgroundTask(taskId) }
    }
  }

  /// Runs on the main thread, with only a moment left: pause, then hand the time back.
  private func legacyExpired(_ transferId: String, identifier: UIBackgroundTaskIdentifier) {
    let expired = lock.withLock { () -> UIBackgroundTaskIdentifier? in
      guard legacyTasks[transferId] == identifier else { return nil }
      legacyGenerations[transferId] = nil
      return legacyTasks.removeValue(forKey: transferId)
    }
    guard let expired else { return }
    onExpired?(transferId)
    UIApplication.shared.endBackgroundTask(expired)
  }
}
