import Foundation
import os

/// Event names of the JS contract.
enum TransferEvent: String, CaseIterable {
  case onProgress, onDone, onFailed, onCancelled, onPaused, onNeedsToken, onShared
}

/// Keeps the app running while transfers move, and says when that time is over.
protocol BackgroundKeeping: AnyObject {
  /// Called with the transfer id when the system takes the time back; the transfer must pause.
  var onExpired: ((String) -> Void)? { get set }
  func began(_ transferId: String, name: String, direction: TransferDirection, size: Int64)
  func progressed(_ transferId: String, bytesDone: Int64)
  func ended(_ transferId: String)
}

/// For tests and anywhere without UIKit.
final class NoBackgroundTime: BackgroundKeeping {
  var onExpired: ((String) -> Void)?
  func began(_ transferId: String, name: String, direction: TransferDirection, size: Int64) {}
  func progressed(_ transferId: String, bytesDone: Int64) {}
  func ended(_ transferId: String) {}
}

let transferLog = Logger(subsystem: "dev.authdeck.transfer", category: "transfer")

/// Short form of a transfer id for logs; the full id is not secret, but logs stay terse.
func logId(_ transferId: String) -> String { String(transferId.prefix(8)) }

/// Pending restart requested while a non-cancelled job is unwinding.
private enum PendingResume {
  /// Explicit caller request (`resume`, `provideToken`, `restart`).
  case explicit
  /// Foreground / network recovery for these pause reasons.
  case afterInterruption(Set<StopReason>)
}

/// One transfer the manager knows about.
private final class Managed {
  let entry: TransferEntry
  var job: TransferJob?
  /// The last token, kept while no job runs, so a pause and resume needs no new one.
  var token: String?
  /// True once `cancel` was initiated while `job` is unwinding.
  var isCancelling = false
  /// True once `forget` was called on a cancelling transfer whose job is still unwinding.
  var pendingForget = false
  /// Set when a resume/token/restart/interruption-recovery arrives while a non-cancelled job stops.
  var pendingResume: PendingResume?
  /// Fresh token supplied while a stopping/restarting job is unwinding.
  var pendingToken: String?
  var meter = ProgressMeter()
  let meterLock = NSLock()

  init(entry: TransferEntry) { self.entry = entry }
}

/// The transfer engine behind the native module: starts, pauses, resumes and cancels jobs, keeps
/// their records on disk, and reports the contract's events. Thread-safe; every public method
/// throws a `TransferFailure` for the JS rejection.
final class TransferManager {
  typealias Emit = (TransferEvent, [String: Any]) -> Void

  private let store: TransferStore
  private let documentsFolder: URL
  private let background: BackgroundKeeping
  private let policy: RetryPolicy
  private let isNetworkAvailable: () -> Bool
  private let sharedFolder: URL?
  private let freeBytes: (URL) -> Int64?
  private let emitterLock = NSLock()
  private var emitter: Emit
  private var emitterOwner: ObjectIdentifier?
  private let queue = DispatchQueue(label: "authdeck-transfer.manager")
  private var transfers: [String: Managed] = [:]

  /// `sharedFolder` is where `SharedInbox` moves files shared into AuthDeck: uploads of files in
  /// it delete them once they end. `freeBytes` reads the free space where downloads land.
  init(store: TransferStore, documentsFolder: URL, background: BackgroundKeeping, policy: RetryPolicy = RetryPolicy(),
       isNetworkAvailable: @escaping () -> Bool = { true }, sharedFolder: URL? = nil,
       freeBytes: @escaping (URL) -> Int64? = freeBytesForImportantUsage, emit: @escaping Emit) {
    self.store = store
    self.documentsFolder = documentsFolder
    self.background = background
    self.policy = policy
    self.isNetworkAvailable = isNetworkAvailable
    self.sharedFolder = sharedFolder
    self.freeBytes = freeBytes
    emitter = emit
    background.onExpired = { [weak self] id in self?.pauseForBackgroundLimit(id) }
    restore()
    if let sharedFolder {
      sweepSharedFolder(in: sharedFolder, keepingPaths: activeSharedPaths())
    }
  }

  // JS API ----------------------------------------------------------------------------------------

  func startUpload(_ request: TransferRequest) throws {
    let valid = try request.validated(isUpload: true)
    try queue.sync {
      if let known = transfers[valid.transferId] { return try restart(known, with: valid) }
      // validated(isUpload:) guarantees a source URL for an upload.
      let source = try readableSource(valid.sourceURL!, size: valid.size)
      var stored = newRecord(valid, direction: .upload)
      stored.sourcePath = source.path
      stored.sourceModifiedAt = source.modifiedAt
      stored.sourceBookmark = source.bookmark
      try begin(stored, token: valid.token)
    }
  }

  func startDownload(_ request: TransferRequest) throws {
    let valid = try request.validated(isUpload: false)
    try queue.sync {
      if let known = transfers[valid.transferId] { return try restart(known, with: valid) }
      try begin(newRecord(valid, direction: .download), token: valid.token)
    }
  }

  func provideToken(_ transferId: String, token: String, endpoint: [String: Any]? = nil) throws {
    let token = try validToken(token)
    let validEnd = try endpoint.map(validEndpoint)
    try queue.sync {
      let managed = try known(transferId)
      let state = managed.entry.snapshot.state
      guard !state.isFinal else { throw finished(state) }
      guard !isCancelling(managed) else { throw finished(.cancelled) }
      let endpointChanged = try applyEndpoint(validEnd, to: managed)
      if let job = managed.job {
        if job.control.isHalted {
          managed.pendingToken = token
          managed.pendingResume = .explicit
        } else if endpointChanged {
          managed.pendingToken = token
          managed.pendingResume = .explicit
          job.stop(.person)
        } else {
          managed.token = token
          job.control.provide(token)
          try setState(managed, .running)
        }
      } else {
        managed.token = token
        if state == .waitingToken {
          try startJob(managed, token: token)
        }
      }
    }
  }

  func pause(_ transferId: String) throws {
    try queue.sync {
      let managed = try known(transferId)
      let state = managed.entry.snapshot.state
      guard !state.isFinal else { throw finished(state) }
      guard !isCancelling(managed) else { throw finished(.cancelled) }
      managed.pendingResume = nil
      if let job = managed.job { return job.stop(.person) }
      guard state != .paused else { return }
      try managed.entry.update {
        $0.state = .paused
        $0.pausedReason = .person
      }
      emit(.onPaused, ["transferId": transferId, "reason": StopReason.person.rawValue])
    }
  }

  /// Carries on a transfer that is paused, or one that failed: from the chunks it has.
  func resume(_ transferId: String, token: String?, endpoint: [String: Any]? = nil) throws {
    let token = try token.map(validToken)
    let validEnd = try endpoint.map(validEndpoint)
    try queue.sync {
      let managed = try known(transferId)
      let state = managed.entry.snapshot.state
      guard !state.isFinal || state == .failed else { throw finished(state) }
      guard !isCancelling(managed) else { throw finished(.cancelled) }
      let endpointChanged = try applyEndpoint(validEnd, to: managed)
      if let job = managed.job {
        if job.control.isHalted {
          if let token { managed.pendingToken = token }
          managed.pendingResume = .explicit
        } else if endpointChanged {
          if let token { managed.pendingToken = token }
          managed.pendingResume = .explicit
          job.stop(.person)
        } else if let token {
          managed.token = token
          job.control.provide(token)
        }
        return
      }
      if let token { managed.token = token }
      try startJob(managed, token: managed.token)
    }
  }

  func cancel(_ transferId: String) throws {
    try queue.sync {
      let managed = try known(transferId)
      let state = managed.entry.snapshot.state
      if state == .cancelled || isCancelling(managed) { return }
      guard state != .done else { throw finished(state) }
      managed.pendingResume = nil
      if let job = managed.job {
        managed.isCancelling = true
        job.stop(.cancel)
        return
      }
      markCancelled(managed)
    }
  }

  func forget(_ transferId: String) throws {
    try queue.sync {
      let managed = try known(transferId)
      let state = managed.entry.snapshot.state
      if managed.job != nil {
        guard isCancelling(managed) else {
          throw TransferFailure(.notAllowed, "The transfer is still \(state.rawValue); cancel it before forgetting it.")
        }
        managed.pendingForget = true
        return
      }
      guard state.isFinal else {
        throw TransferFailure(.notAllowed, "The transfer is still \(state.rawValue); cancel it before forgetting it.")
      }
      finalizeForget(managed)
    }
  }

  func list() -> [[String: Any]] {
    queue.sync {
      transfers.values
        .filter { !$0.pendingForget }
        .map(\.entry.snapshot)
        .sorted { $0.updatedAt > $1.updatedAt }
        .map(\.jsRecord)
    }
  }

  /// Deletes staged shared-inbox files the person dismissed without sending, strictly inside
  /// `sharedFolder` and skipping any file referenced by an active upload.
  func dismissShared(_ uris: [String]) {
    queue.sync {
      guard let sharedFolder else { return }
      let active = activeSharedPaths()
      for uri in uris {
        guard let url = URL(string: uri), url.isFileURL else { continue }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        guard !active.contains(resolved.path) else { continue }
        removeSharedFile(at: resolved, in: sharedFolder)
      }
    }
  }

  // App lifecycle ---------------------------------------------------------------------------------

  /// The app came to the front: transfers the background limit or the network paused carry on.
  func resumeAfterInterruption(_ reasons: Set<StopReason>) {
    queue.async {
      for managed in self.transfers.values where !managed.pendingForget && !self.isCancelling(managed) {
        if let job = managed.job {
          guard job.control.isHalted, job.control.stopReason != .cancel else { continue }
          if let stopReason = job.control.stopReason, !reasons.contains(stopReason) { continue }
          self.recordInterruptionResume(managed, reasons: reasons)
          continue
        }
        let record = managed.entry.snapshot
        guard record.state == .paused, let reason = record.pausedReason, reasons.contains(reason) else { continue }
        transferLog.info("resuming \(logId(record.transferId), privacy: .public) after \(reason.rawValue, privacy: .public)")
        do { try self.startJob(managed, token: managed.token) } catch let failure as TransferFailure {
          self.failWithoutStarting(managed, failure)
        } catch {
          transferLog.error("resume of \(logId(record.transferId), privacy: .public) failed to save its state")
        }
      }
    }
  }

  /// Sends `onNeedsToken` again for every transfer waiting for one: JS may not have been listening
  /// when it was first sent (the app was just started).
  func announceWaiting() {
    queue.async {
      for managed in self.transfers.values
      where !managed.pendingForget && !self.isCancelling(managed) && managed.entry.snapshot.state == .waitingToken {
        self.emit(.onNeedsToken, ["transferId": managed.entry.transferId])
      }
    }
  }

  /// Where events go. The manager outlives a JS reload, so each module instance tags itself with
  /// `owner` and calls `clearEmitter(for:)` on destroy, preventing an old instance tearing down
  /// after a reload from wiping the new instance's emitter.
  func setEmitter(owner: ObjectIdentifier? = nil, _ emit: @escaping Emit) {
    emitterLock.withLock {
      emitterOwner = owner
      emitter = emit
    }
  }

  func clearEmitter(for owner: ObjectIdentifier) {
    emitterLock.withLock {
      guard emitterOwner == owner else { return }
      emitterOwner = nil
      emitter = { _, _ in }
    }
  }

  private func emit(_ event: TransferEvent, _ body: [String: Any]) {
    let current = emitterLock.withLock { emitter }
    current(event, body)
  }

  // Internals -------------------------------------------------------------------------------------

  /// Loads every saved record. A transfer that was running (or waiting) when the app died needs a
  /// new token: tokens are never written to disk. One paused by background time or the network
  /// carries on as soon as JS hands one over.
  private func restore() {
    for record in store.loadAll() {
      let entry = TransferEntry(record, store: store)
      let isInterrupted = record.state == .running || (record.state == .paused && record.pausedReason != .person)
      if isInterrupted || record.state == .waitingToken {
        saveBestEffort(entry) {
          $0.state = .waitingToken
          $0.pausedReason = nil
        }
      }
      transfers[record.transferId] = Managed(entry: entry)
    }
  }

  private func known(_ transferId: String) throws -> Managed {
    guard let managed = transfers[transferId], !managed.pendingForget else {
      throw TransferFailure(.unknownTransfer, "No transfer with that id on this phone; it may have been forgotten.")
    }
    return managed
  }

  private func isCancelling(_ managed: Managed) -> Bool {
    managed.isCancelling || managed.job?.control.stopReason == .cancel
  }

  private func finished(_ state: TransferState) -> TransferFailure {
    TransferFailure(.notAllowed, "The transfer is already \(state.rawValue); start a new one.")
  }

  private func applyEndpoint(_ endpoint: ValidEndpoint?, to managed: Managed) throws -> Bool {
    guard let endpoint else { return false }
    let current = managed.entry.snapshot
    let changed = current.host != endpoint.host || current.port != endpoint.port || current.spkiSha256 != endpoint.pin.hex
    guard changed else { return false }
    try managed.entry.update {
      $0.host = endpoint.host
      $0.port = endpoint.port
      $0.spkiSha256 = endpoint.pin.hex
    }
    return true
  }

  private func recordInterruptionResume(_ managed: Managed, reasons: Set<StopReason>) {
    switch managed.pendingResume {
    case .explicit: break
    case .afterInterruption(let existing): managed.pendingResume = .afterInterruption(existing.union(reasons))
    case nil: managed.pendingResume = .afterInterruption(reasons)
    }
  }

  private func shouldAutoResume(_ pending: PendingResume?, for reason: StopReason) -> Bool {
    switch pending {
    case .explicit: return true
    case .afterInterruption(let reasons): return reasons.contains(reason)
    case nil: return false
    }
  }

  private func activeSharedPaths() -> Set<String> {
    Set(transfers.values.compactMap { managed -> String? in
      let record = managed.entry.snapshot
      guard record.direction == .upload, record.state != .done, record.state != .cancelled,
            let path = record.sourcePath else { return nil }
      return URL(fileURLWithPath: path).resolvingSymlinksInPath().standardizedFileURL.path
    })
  }

  private func newRecord(_ valid: ValidTransferRequest, direction: TransferDirection) -> StoredTransfer {
    StoredTransfer(transferId: valid.transferId, direction: direction, name: valid.name, size: valid.size, chunkSize: valid.chunkSize,
                   connections: valid.connections, host: valid.host, port: valid.port, spkiSha256: valid.pin.hex, state: .running,
                   updatedAt: nowMillis())
  }

  /// Checks the file can be read and has the offered size, and bookmarks it while its security
  /// scope is open (see `sourceBookmark(for:)`).
  private func readableSource(_ url: URL, size: Int64) throws -> (path: String, modifiedAt: Double, bookmark: Data?) {
    let isScoped = url.startAccessingSecurityScopedResource()
    defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
    let fd = open(url.path, O_RDONLY)
    guard fd >= 0 else { throw TransferFailure(.sourceUnreadable, "Can't read the file to send. Pick it again.") }
    defer { close(fd) }
    var info = stat()
    guard fstat(fd, &info) == 0 else { throw TransferFailure(.sourceUnreadable, "Can't read the file to send. Pick it again.") }
    guard Int64(info.st_size) == size else {
      throw TransferFailure(.sourceChanged, "The file is \(info.st_size) bytes now, not the \(size) offered. Send it again.")
    }
    return (url.path, modificationTime(info), sourceBookmark(for: url))
  }

  private func begin(_ stored: StoredTransfer, token: String) throws {
    try admit(stored)
    let managed = Managed(entry: TransferEntry(stored, store: store))
    managed.token = token
    try managed.entry.update { _ in }
    transfers[stored.transferId] = managed
    try startJob(managed, token: token)
  }

  /// A start for an id this phone already knows: new endpoint and token, then carry on.
  private func restart(_ managed: Managed, with valid: ValidTransferRequest) throws {
    guard !managed.pendingForget, !isCancelling(managed) else { throw finished(.cancelled) }
    let current = managed.entry.snapshot
    guard !current.state.isFinal || current.state == .failed else { throw finished(current.state) }
    let configChanged = current.host != valid.host || current.port != valid.port
      || current.spkiSha256 != valid.pin.hex || current.connections != valid.connections
    if configChanged {
      try managed.entry.update {
        $0.host = valid.host
        $0.port = valid.port
        $0.spkiSha256 = valid.pin.hex
        $0.connections = valid.connections
      }
    }
    if let job = managed.job {
      if job.control.isHalted {
        managed.pendingToken = valid.token
        managed.pendingResume = .explicit
      } else if configChanged {
        managed.pendingToken = valid.token
        managed.pendingResume = .explicit
        job.stop(.person)
      } else {
        managed.token = valid.token
        job.control.provide(valid.token)
        try setState(managed, .running)
      }
      return
    }
    managed.token = valid.token
    try startJob(managed, token: valid.token)
  }

  /// Refuses a download the phone has no room for, counting every other open download. Runs on
  /// `queue`, like every start, so the check and the start that follows are one step: two starts
  /// can't both pass on the same free bytes.
  private func admit(_ record: StoredTransfer) throws {
    guard record.direction == .download else { return }
    try checkDownloadSpace(for: record, among: transfers.values.map(\.entry.snapshot), free: freeBytes(documentsFolder))
  }

  /// A paused transfer the app tried to carry on by itself, which can't start: it fails, and JS hears why.
  private func failWithoutStarting(_ managed: Managed, _ failure: TransferFailure) {
    let transferId = managed.entry.transferId
    transferLog.error("resume of \(logId(transferId), privacy: .public) refused: \(failure.code.rawValue, privacy: .public)")
    saveBestEffort(managed.entry) {
      $0.state = .failed
      $0.pausedReason = nil
      $0.error = failure.code
      $0.errorMessage = failure.message
    }
    emit(.onFailed, ["transferId": transferId, "code": failure.code.rawValue, "message": failure.message])
  }

  /// Starts a job on its own thread. Without a token it waits in `waiting-token`. A download
  /// starts (or resumes) only if the phone has room for it (`admit`).
  private func startJob(_ managed: Managed, token: String?) throws {
    let transferId = managed.entry.transferId
    try admit(managed.entry.snapshot)
    let record = try managed.entry.update {
      $0.state = token == nil ? .waitingToken : .running
      $0.pausedReason = nil
      $0.error = nil
      $0.errorMessage = nil
    }
    weak var weakControl: JobControl?
    let control = JobControl(token: token) { [weak self] in
      guard let control = weakControl else { return }
      self?.tokenNeeded(transferId, control: control)
    }
    weakControl = control
    var environment = JobEnvironment(documentsFolder: documentsFolder)
    environment.policy = policy
    environment.isNetworkAvailable = isNetworkAvailable
    environment.onProgress = { [weak self, weak managed, weak control] bytes in
      guard let managed, let control else { return }
      self?.progress(managed, control: control, bytes: bytes)
    }
    let job = TransferJob(entry: managed.entry, control: control, partFile: store.partFile(transferId), environment: environment)
    managed.job = job
    managed.meter = ProgressMeter()
    transferLog.info("start \(logId(transferId), privacy: .public) \(record.direction.rawValue, privacy: .public) \(record.layout.count) chunks x\(record.connections)")
    if token == nil { emit(.onNeedsToken, ["transferId": transferId]) }
    background.began(transferId, name: record.name, direction: record.direction, size: record.size)
    let thread = Thread { [weak self] in
      let outcome = job.run()
      self?.queue.async { self?.jobEnded(managed, job: job, outcome: outcome) }
    }
    thread.name = "authdeck-transfer.job"
    thread.qualityOfService = .userInitiated
    thread.start()
  }

  private func tokenNeeded(_ transferId: String, control: JobControl) {
    queue.async {
      guard let managed = self.transfers[transferId],
            managed.job?.control === control,
            !control.isHalted,
            !managed.pendingForget,
            !self.isCancelling(managed) else { return }
      transferLog.info("token refused for \(logId(transferId), privacy: .public); waiting for a new one")
      managed.token = nil
      self.saveBestEffort(managed.entry) { $0.state = .waitingToken }
      self.emit(.onNeedsToken, ["transferId": transferId])
    }
  }

  /// For state changes after the fact (a job ended, the app restarted): memory keeps the change
  /// even if the disk refuses it, and the log says so.
  private func saveBestEffort(_ entry: TransferEntry, _ change: (inout StoredTransfer) -> Void) {
    do { try entry.update(change) } catch {
      transferLog.error("saving \(logId(entry.transferId), privacy: .public) failed: \((error as NSError).code)")
    }
  }

  private func setState(_ managed: Managed, _ state: TransferState) throws {
    guard managed.entry.snapshot.state != state else { return }
    try managed.entry.update { $0.state = state }
  }

  private func progress(_ managed: Managed, control: JobControl, bytes: Int64) {
    guard !control.isHalted else { return }
    let record = managed.entry.snapshot
    guard record.state == .running else { return }
    let speed = managed.meterLock.withLock { managed.meter.record(bytes: bytes, at: ProcessInfo.processInfo.systemUptime) }
    guard let speed, !control.isHalted else { return }
    background.progressed(record.transferId, bytesDone: bytes)
    emit(.onProgress, ["transferId": record.transferId, "bytesDone": bytes, "bytesTotal": record.size, "bytesPerSecond": speed.rounded()])
  }

  private func pauseForBackgroundLimit(_ transferId: String) {
    queue.async {
      guard let managed = self.transfers[transferId], let job = managed.job, !self.isCancelling(managed) else { return }
      managed.pendingResume = nil
      transferLog.info("background time ended for \(logId(transferId), privacy: .public)")
      job.stop(.backgroundLimit)
    }
  }

  private func jobEnded(_ managed: Managed, job: TransferJob, outcome: JobOutcome) {
    guard managed.job === job else { return }
    managed.job = nil
    let freshToken = managed.pendingToken
    managed.pendingToken = nil
    managed.token = freshToken ?? job.control.token
    let transferId = managed.entry.transferId
    let wasCancelling = managed.isCancelling || job.control.stopReason == .cancel
    let pendingResume = managed.pendingResume
    let pendingForget = managed.pendingForget
    managed.isCancelling = false
    managed.pendingResume = nil
    managed.pendingForget = false
    background.ended(transferId)

    let effectiveOutcome: JobOutcome
    if wasCancelling {
      switch outcome {
      case .done: effectiveOutcome = outcome
      case .failed, .stopped: effectiveOutcome = .stopped(.cancel)
      }
    } else {
      effectiveOutcome = outcome
    }

    switch effectiveOutcome {
    case .done(let size, let savedURL, let savedName):
      transferLog.info("done \(logId(transferId), privacy: .public)")
      saveBestEffort(managed.entry) {
        $0.state = .done
        $0.chunkSha256 = [:]
      }
      try? FileManager.default.removeItem(at: store.partFile(transferId))
      deleteSharedCopy(managed.entry.snapshot)
      var event: [String: Any] = ["transferId": transferId, "size": size]
      if let savedURL { event["savedUri"] = savedURL.absoluteString }
      if let savedName { event["savedName"] = savedName }
      emit(.onProgress, ["transferId": transferId, "bytesDone": size, "bytesTotal": size, "bytesPerSecond": 0])
      emit(.onDone, event)
      if pendingForget { finalizeForget(managed) }
    case .failed(let failure):
      if !pendingForget, case .explicit = pendingResume {
        transferLog.info("restarting \(logId(transferId), privacy: .public) after explicit resume during failure")
        do {
          try startJob(managed, token: managed.token)
          return
        } catch let startFailure as TransferFailure {
          failWithoutStarting(managed, startFailure)
          return
        } catch {
          transferLog.error("restart of \(logId(transferId), privacy: .public) failed to save its state")
        }
      }
      transferLog.error("failed \(logId(transferId), privacy: .public): \(failure.code.rawValue, privacy: .public)")
      saveBestEffort(managed.entry) {
        $0.state = .failed
        $0.error = failure.code
        $0.errorMessage = failure.message
      }
      emit(.onFailed, ["transferId": transferId, "code": failure.code.rawValue, "message": failure.message])
      if pendingForget { finalizeForget(managed) }
    case .stopped(.cancel):
      markCancelled(managed)
      if pendingForget { finalizeForget(managed) }
    case .stopped(let reason):
      if !pendingForget, shouldAutoResume(pendingResume, for: reason) {
        transferLog.info("auto-resuming \(logId(transferId), privacy: .public) after \(reason.rawValue, privacy: .public)")
        do {
          try startJob(managed, token: managed.token)
          return
        } catch let failure as TransferFailure {
          failWithoutStarting(managed, failure)
          return
        } catch {
          transferLog.error("resume of \(logId(transferId), privacy: .public) failed to save its state")
        }
      }
      transferLog.info("paused \(logId(transferId), privacy: .public): \(reason.rawValue, privacy: .public)")
      saveBestEffort(managed.entry) {
        $0.state = .paused
        $0.pausedReason = reason
      }
      emit(.onPaused, ["transferId": transferId, "reason": reason.rawValue])
    }
  }

  private func finalizeForget(_ managed: Managed) {
    deleteSharedCopy(managed.entry.snapshot)
    managed.entry.removeFromDisk()
    transfers[managed.entry.transferId] = nil
  }

  /// Deletes everything native holds for the transfer; the record stays in memory as `cancelled`
  /// until it is forgotten, so `listTransfers` still shows how it ended.
  private func markCancelled(_ managed: Managed) {
    let transferId = managed.entry.transferId
    transferLog.info("cancelled \(logId(transferId), privacy: .public)")
    deleteSharedCopy(managed.entry.snapshot)
    managed.entry.removeFromDisk()
    managed.token = nil
    saveBestEffort(managed.entry) {
      $0.state = .cancelled
      $0.chunkSha256 = [:]
    }
    emit(.onCancelled, ["transferId": transferId])
  }

  /// A file shared into AuthDeck is AuthDeck's own copy, kept only for its upload: once the upload
  /// is done, cancelled or forgotten, the copy (and its batch folder, when empty) goes.
  private func deleteSharedCopy(_ record: StoredTransfer) {
    guard record.direction == .upload, let sharedFolder, let path = record.sourcePath else { return }
    removeSharedFile(at: URL(fileURLWithPath: path), in: sharedFolder)
  }

  private func removeSharedFile(at file: URL, in sharedFolder: URL) {
    let resolved = file.resolvingSymlinksInPath().standardizedFileURL
    guard let batch = sharedBatchFolder(containing: resolved, in: sharedFolder) else { return }
    let fileManager = FileManager.default
    do {
      if fileManager.fileExists(atPath: resolved.path) { try fileManager.removeItem(at: resolved) }
      guard fileManager.fileExists(atPath: batch.path) else { return }
      if try fileManager.contentsOfDirectory(atPath: batch.path).isEmpty { try fileManager.removeItem(at: batch) }
    } catch {
      transferLog.error("deleting shared file failed: \((error as NSError).code)")
    }
  }
}

/// The batch folder (`<shared>/<batch>/`) a file shared into AuthDeck sits in, or nil for any file
/// elsewhere, so nothing outside the shared folder is ever deleted.
func sharedBatchFolder(containing file: URL, in sharedFolder: URL) -> URL? {
  let shared = sharedFolder.resolvingSymlinksInPath().standardizedFileURL.pathComponents
  let resolved = file.resolvingSymlinksInPath().standardizedFileURL
  let parts = resolved.pathComponents
  guard parts.count == shared.count + 2, Array(parts.prefix(shared.count)) == shared else { return nil }
  return resolved.deletingLastPathComponent()
}
