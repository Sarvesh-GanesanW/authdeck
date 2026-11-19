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
  /// Transfers that want a legacy background task; one that ended before the main thread got to
  /// begin its task gives it straight back.
  private var legacyWanted: Set<String> = []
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
      legacyWanted.remove(transferId)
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
      let wasRunning = self.lock.withLock { self.continuedTasks.removeValue(forKey: transferId) != nil }
      if wasRunning { self.onExpired?(transferId) }
      task.setTaskCompleted(success: false)
    }
  }

  // Before iOS 26 ---------------------------------------------------------------------------------

  private func beginLegacy(_ transferId: String) {
    lock.withLock { _ = legacyWanted.insert(transferId) }
    // The keeper lives as long as the process (one engine per process), so strong captures are fine.
    DispatchQueue.main.async {
      let identifier = UIApplication.shared.beginBackgroundTask(withName: "AuthDeck file transfer") {
        self.legacyExpired(transferId)
      }
      guard identifier != .invalid else { return }
      let isKept = self.lock.withLock { () -> Bool in
        guard self.legacyWanted.contains(transferId), self.legacyTasks[transferId] == nil else { return false }
        self.legacyTasks[transferId] = identifier
        return true
      }
      if !isKept { UIApplication.shared.endBackgroundTask(identifier) }
    }
  }

  /// Runs on the main thread, with only a moment left: pause, then hand the time back.
  private func legacyExpired(_ transferId: String) {
    let identifier = lock.withLock { () -> UIBackgroundTaskIdentifier? in
      legacyWanted.remove(transferId)
      return legacyTasks.removeValue(forKey: transferId)
    }
    guard let identifier else { return }
    onExpired?(transferId)
    UIApplication.shared.endBackgroundTask(identifier)
  }
}
