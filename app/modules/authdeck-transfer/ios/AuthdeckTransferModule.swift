import ExpoModulesCore
import Foundation

/// `UploadStart` / `DownloadStart` from index.ts. Missing fields keep these defaults and then fail
/// validation with `bad_input`.
struct TransferStartRecord: Record {
  @Field var transferId: String = ""
  @Field var token: String = ""
  @Field var host: String = ""
  @Field var port: Double = 0
  @Field var spkiSha256: String = ""
  @Field var chunkSize: Double = 0
  @Field var connections: Double = 0
  @Field var name: String = ""
  @Field var size: Double = -1
  @Field var sourceUri: String?

  var request: TransferRequest {
    TransferRequest(transferId: transferId, token: token, host: host, port: port, spkiSha256: spkiSha256, chunkSize: chunkSize,
                    connections: connections, name: name, size: size, sourceUri: sourceUri)
  }
}

/// One engine per process: it outlives a JS reload, so transfers keep running while the module is
/// re-created. Built on first use.
private enum Engine {
  static let background = SystemBackgroundTime(bundleIdentifier: Bundle.main.bundleIdentifier ?? "dev.authdeck.app")
  static let network = NetworkWatch { manager?.resumeAfterInterruption([.network]) }
  static let manager: TransferManager? = {
    do {
      let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      return TransferManager(store: try TransferStore(folder: TransferStore.standardFolder()), documentsFolder: documents,
                             background: background, isNetworkAvailable: { network.isAvailable },
                             sharedFolder: try SharedInbox.standardDestination(), emit: { _, _ in })
    } catch {
      transferLog.error("transfer store unavailable: \((error as NSError).code)")
      return nil
    }
  }()
  static let inbox = try? SharedInbox.standard()
}

/// Native file transfer to and from AuthDeck Agent. The contract is in
/// modules/authdeck-transfer/index.ts; the engine is in Engine/.
public final class AuthdeckTransferModule: Module {
  private var isObservingShared = false
  private let sharedLock = NSLock()

  public func definition() -> ModuleDefinition {
    Name("AuthdeckTransfer")

    Events(TransferEvent.allCases.map(\.rawValue))

    OnCreate {
      self.attachEmitter()
      _ = Engine.network
      self.observeShareNotifications()
    }

    OnDestroy {
      Engine.manager?.clearEmitter(for: ObjectIdentifier(self))
      CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque())
    }

    OnAppEntersForeground {
      var reasons: Set<StopReason> = [.backgroundLimit]
      if Engine.network.isAvailable { reasons.insert(.network) }
      Engine.manager?.resumeAfterInterruption(reasons)
      self.deliverShared()
    }

    OnStartObserving(TransferEvent.onNeedsToken.rawValue) {
      Engine.manager?.announceWaiting()
    }

    OnStartObserving(TransferEvent.onShared.rawValue) {
      self.sharedLock.withLock { self.isObservingShared = true }
    }

    OnStopObserving(TransferEvent.onShared.rawValue) {
      self.sharedLock.withLock { self.isObservingShared = false }
    }

    AsyncFunction("startUpload") { (start: TransferStartRecord, promise: Promise) in
      self.settle(promise) { try $0.startUpload(start.request) }
    }

    AsyncFunction("startDownload") { (start: TransferStartRecord, promise: Promise) in
      self.settle(promise) { try $0.startDownload(start.request) }
    }

    AsyncFunction("provideToken") { (transferId: String, token: String, endpoint: [String: Any]?, promise: Promise) in
      self.settle(promise) { try $0.provideToken(try validTransferId(transferId), token: token, endpoint: endpoint) }
    }

    AsyncFunction("pause") { (transferId: String, promise: Promise) in
      self.settle(promise) { try $0.pause(try validTransferId(transferId)) }
    }

    AsyncFunction("resume") { (transferId: String, token: String?, endpoint: [String: Any]?, promise: Promise) in
      self.settle(promise) { try $0.resume(try validTransferId(transferId), token: token, endpoint: endpoint) }
    }

    AsyncFunction("cancel") { (transferId: String, promise: Promise) in
      self.settle(promise) { try $0.cancel(try validTransferId(transferId)) }
    }

    AsyncFunction("forget") { (transferId: String, promise: Promise) in
      self.settle(promise) { try $0.forget(try validTransferId(transferId)) }
    }

    AsyncFunction("listTransfers") { (promise: Promise) in
      self.settle(promise) { $0.list() }
    }

    AsyncFunction("takeSharedItems") { (promise: Promise) in
      do {
        promise.resolve(try Engine.inbox?.take().map(\.jsObject) ?? [])
      } catch {
        promise.reject(TransferErrorCode.internal.rawValue, "Reading the files shared to AuthDeck failed (\((error as NSError).code)).")
      }
    }

    AsyncFunction("dismissShared") { (uris: [String], promise: Promise) in
      self.settle(promise) { $0.dismissShared(uris) }
    }
  }

  /// Routes the engine's events to this module instance (weakly: a JS reload replaces it).
  private func attachEmitter() {
    Engine.manager?.setEmitter(owner: ObjectIdentifier(self)) { [weak self] event, body in self?.sendEvent(event.rawValue, body) }
  }

  /// Runs one call against the engine and settles its promise: a value, or the contract's code.
  private func settle(_ promise: Promise, _ call: (TransferManager) throws -> Any?) {
    guard let manager = Engine.manager else {
      return promise.reject(TransferErrorCode.internal.rawValue, "AuthDeck can't open its transfer records. Restart the app; if it persists, free some space.")
    }
    do {
      let value = try call(manager)
      if let value { promise.resolve(value) } else { promise.resolve() }
    } catch let failure as TransferFailure {
      promise.reject(failure.code.rawValue, failure.message)
    } catch {
      promise.reject(TransferErrorCode.internal.rawValue, "The transfer engine failed (\(type(of: error))).")
    }
  }

  /// The share extension posts a Darwin notification after each batch; while AuthDeck is open that
  /// becomes `onShared`.
  private func observeShareNotifications() {
    let observer = Unmanaged.passUnretained(self).toOpaque()
    CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), observer, { _, observer, _, _, _ in
      guard let observer else { return }
      Unmanaged<AuthdeckTransferModule>.fromOpaque(observer).takeUnretainedValue().deliverShared()
    }, sharedItemsNotification as CFString, nil, .deliverImmediately)
  }

  /// Emits `onShared` with whatever is waiting, but only while JS listens: taking items no one
  /// hears about would lose them.
  private func deliverShared() {
    guard sharedLock.withLock({ isObservingShared }), let inbox = Engine.inbox else { return }
    do {
      let items = try inbox.take()
      if !items.isEmpty { sendEvent(TransferEvent.onShared.rawValue, ["items": items.map(\.jsObject)]) }
    } catch {
      transferLog.error("reading shared items failed: \((error as NSError).code)")
    }
  }
}
