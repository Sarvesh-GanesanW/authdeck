import Foundation
import Network

/// Whether the phone has any usable network. A transfer whose retries run out while there is none
/// pauses with `network` instead of failing, and carries on when this sees a network again.
final class NetworkWatch {
  private let monitor = NWPathMonitor()
  private let lock = NSLock()
  private var isSatisfied = true

  /// `onAvailable` runs each time the network comes back after being gone.
  init(onAvailable: @escaping () -> Void) {
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self else { return }
      let isNowSatisfied = path.status == .satisfied
      let cameBack = self.lock.withLock { () -> Bool in
        defer { self.isSatisfied = isNowSatisfied }
        return isNowSatisfied && !self.isSatisfied
      }
      if cameBack { onAvailable() }
    }
    monitor.start(queue: DispatchQueue(label: "authdeck-transfer.network"))
  }

  var isAvailable: Bool { lock.withLock { isSatisfied } }

  deinit { monitor.cancel() }
}
