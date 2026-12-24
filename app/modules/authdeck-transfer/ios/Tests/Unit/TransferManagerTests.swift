import XCTest
@testable import AuthdeckTransferEngine

/// The manager's bookkeeping without a network: what JS sees for each call and state.
final class TransferManagerTests: XCTestCase {
  private var events: [(TransferEvent, [String: Any])] = []
  private let eventsLock = NSLock()

  private func manager(store: TransferStore, sharedFolder: URL? = nil) throws -> TransferManager {
    TransferManager(store: store, documentsFolder: try temporaryFolder(), background: NoBackgroundTime(),
                    policy: RetryPolicy(firstDelay: 0.01, maxDelay: 0.01, maxAttempts: 1000), sharedFolder: sharedFolder) { [weak self] event, body in
      guard let self else { return }
      self.eventsLock.withLock { self.events.append((event, body)) }
    }
  }

  private func code(_ call: () throws -> Void) -> TransferErrorCode? {
    do {
      try call()
      return nil
    } catch {
      return (error as? TransferFailure)?.code
    }
  }

  func testATransferThatWasRunningWhenTheAppDiedWaitsForAToken() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    try store.save(sampleRecord("a" + String(repeating: "0", count: 31), state: .running))
    var paused = sampleRecord("b" + String(repeating: "0", count: 31), state: .paused)
    paused.pausedReason = .backgroundLimit
    try store.save(paused)
    var pausedByPerson = sampleRecord("c" + String(repeating: "0", count: 31), state: .paused)
    pausedByPerson.pausedReason = .person
    try store.save(pausedByPerson)

    let states = Dictionary(uniqueKeysWithValues: try manager(store: store).list().map { ($0["transferId"] as! String, $0["state"] as! String) })

    XCTAssertEqual(states["a" + String(repeating: "0", count: 31)], "waiting-token")
    XCTAssertEqual(states["b" + String(repeating: "0", count: 31)], "waiting-token")
    XCTAssertEqual(states["c" + String(repeating: "0", count: 31)], "paused")
  }

  func testCallsForAnUnknownIdAreRefused() throws {
    let manager = try manager(store: try TransferStore(folder: try temporaryFolder()))
    let id = String(repeating: "f", count: 32)
    XCTAssertEqual(code { try manager.pause(id) }, .unknownTransfer)
    XCTAssertEqual(code { try manager.cancel(id) }, .unknownTransfer)
    XCTAssertEqual(code { try manager.forget(id) }, .unknownTransfer)
    XCTAssertEqual(code { try manager.provideToken(id, token: "ft1_x") }, .unknownTransfer)
  }

  func testPausingAWaitingTransferReportsAPauseByThePerson() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = sampleRecord(state: .waitingToken)
    try store.save(record)
    let manager = try manager(store: store)

    try manager.pause(record.transferId)

    XCTAssertEqual(manager.list().first?["state"] as? String, "paused")
    XCTAssertEqual(events.last?.0, .onPaused)
    XCTAssertEqual(events.last?.1["reason"] as? String, "person")
  }

  func testCancelDeletesEverythingAndForgetDropsTheRecord() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = sampleRecord(state: .paused)
    try store.save(record)
    try Data([1]).write(to: store.partFile(record.transferId))
    let manager = try manager(store: store)

    XCTAssertEqual(code { try manager.forget(record.transferId) }, .notAllowed)
    try manager.cancel(record.transferId)

    XCTAssertEqual(store.loadAll(), [])
    XCTAssertFalse(FileManager.default.fileExists(atPath: store.partFile(record.transferId).path))
    XCTAssertEqual(manager.list().first?["state"] as? String, "cancelled")
    XCTAssertEqual(events.last?.0, .onCancelled)
    try manager.forget(record.transferId)
    XCTAssertTrue(manager.list().isEmpty)
  }

  func testAFinishedTransferCannotBeResumed() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = sampleRecord(state: .done)
    try store.save(record)
    let manager = try manager(store: store)

    XCTAssertEqual(code { try manager.resume(record.transferId, token: nil) }, .notAllowed)
    XCTAssertEqual(code { try manager.cancel(record.transferId) }, .notAllowed)
  }

  func testAFailedTransferGoesOnWhereItStopped() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    var record = sampleRecord(state: .failed)
    record.error = .unreachable
    record.errorMessage = "Can't reach the computer."
    try store.save(record)
    let manager = try manager(store: store)

    try manager.resume(record.transferId, token: "ft1_new")

    XCTAssertEqual(manager.list().first?["state"] as? String, "running")
    XCTAssertNil(manager.list().first?["error"])
    XCTAssertEqual(store.loadAll().first?.chunkSha256, record.chunkSha256, "what it has of the file is gone")
    try manager.cancel(record.transferId)
    waitForEvent(.onCancelled)
  }

  func testAnUploadOfAMissingFileIsRefused() throws {
    let manager = try manager(store: try TransferStore(folder: try temporaryFolder()))
    let request = TransferRequest(transferId: String(repeating: "1", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47748,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 4,
                                  name: "x.bin", size: 10, sourceUri: "file:///nonexistent/x.bin")
    XCTAssertEqual(code { try manager.startUpload(request) }, .sourceUnreadable)
  }

  /// A file in `<shared>/batch-1/`, as `SharedInbox` leaves one.
  private func sharedFile(in sharedFolder: URL) throws -> URL {
    let batch = sharedFolder.appendingPathComponent("batch-1", isDirectory: true)
    try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: true)
    let file = batch.appendingPathComponent("shared.pdf")
    try Data(repeating: 7, count: 10).write(to: file)
    return file
  }

  private func waitForEvent(_ event: TransferEvent, timeout: TimeInterval = 10) {
    let deadline = Date(timeIntervalSinceNow: timeout)
    while Date() < deadline {
      if eventsLock.withLock({ events.contains { $0.0 == event } }) { return }
      Thread.sleep(forTimeInterval: 0.01)
    }
    XCTFail("no \(event) within \(timeout) s")
  }

  func testAnUploadKeepsABookmarkAndCancellingDeletesTheSharedCopy() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let shared = try temporaryFolder()
    let file = try sharedFile(in: shared)
    let manager = try manager(store: store, sharedFolder: shared)
    // Nothing listens on this port: the job keeps retrying until it is cancelled.
    let request = TransferRequest(transferId: String(repeating: "2", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "shared.pdf", size: 10, sourceUri: file.absoluteString)

    try manager.startUpload(request)
    XCTAssertNotNil(store.loadAll().first?.sourceBookmark, "the upload's record has no bookmark to reopen the file after a restart")
    try manager.cancel(request.transferId)
    waitForEvent(.onCancelled)

    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.deletingLastPathComponent().path))
  }

  func testForgettingAFailedUploadDeletesTheSharedCopy() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let shared = try temporaryFolder()
    let file = try sharedFile(in: shared)
    try Data([1]).write(to: file.deletingLastPathComponent().appendingPathComponent("other.pdf"))
    var record = sampleRecord(state: .failed)
    record.direction = .upload
    record.sourcePath = file.path
    try store.save(record)
    let manager = try manager(store: store, sharedFolder: shared)

    try manager.forget(record.transferId)

    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: file.deletingLastPathComponent().path), "a batch with another file was deleted")
  }

  func testForgettingAnUploadOfAPickedFileLeavesTheFile() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let picked = try temporaryFolder().appendingPathComponent("mine.pdf")
    try Data([1]).write(to: picked)
    var record = sampleRecord(state: .failed)
    record.direction = .upload
    record.sourcePath = picked.path
    try store.save(record)
    let manager = try manager(store: store, sharedFolder: try temporaryFolder())

    try manager.forget(record.transferId)

    XCTAssertTrue(FileManager.default.fileExists(atPath: picked.path))
  }

  func testForgetSucceedsImmediatelyAfterCancelWhileJobIsStopping() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let shared = try temporaryFolder()
    let file = try sharedFile(in: shared)
    let manager = try manager(store: store, sharedFolder: shared)
    let request = TransferRequest(transferId: String(repeating: "3", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "shared.pdf", size: 10, sourceUri: file.absoluteString)

    try manager.startUpload(request)
    XCTAssertEqual(code { try manager.forget(request.transferId) }, .notAllowed)
    try manager.cancel(request.transferId)
    try manager.forget(request.transferId)
    XCTAssertTrue(manager.list().isEmpty)
    XCTAssertEqual(code { try manager.forget(request.transferId) }, .unknownTransfer)

    waitForEvent(.onCancelled)
    XCTAssertTrue(manager.list().isEmpty)
    XCTAssertTrue(store.loadAll().isEmpty)
    XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
  }

  func testCancelOverridesPauseWhileJobIsStopping() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let manager = try manager(store: store)
    let request = TransferRequest(transferId: String(repeating: "4", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "a.bin", size: 10, sourceUri: nil)

    try manager.startDownload(request)
    try manager.pause(request.transferId)
    try manager.cancel(request.transferId)
    waitForEvent(.onCancelled)

    XCTAssertEqual(eventsLock.withLock { events.filter { $0.0 == .onPaused }.count }, 0)
    XCTAssertEqual(manager.list().first?["state"] as? String, "cancelled")
    XCTAssertTrue(store.loadAll().isEmpty)
  }

  func testResumeWhileJobIsStoppingAutomaticallyRestartsWithoutPausing() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let manager = try manager(store: store)
    let request = TransferRequest(transferId: String(repeating: "5", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "b.bin", size: 10, sourceUri: nil)

    try manager.startDownload(request)
    try manager.pause(request.transferId)
    try manager.resume(request.transferId, token: "ft1_new")
    Thread.sleep(forTimeInterval: 0.15)

    XCTAssertEqual(eventsLock.withLock { events.filter { $0.0 == .onPaused }.count }, 0)
    XCTAssertEqual(manager.list().first?["state"] as? String, "running")
    try manager.cancel(request.transferId)
    waitForEvent(.onCancelled)
  }

  func testProvideTokenWhileJobIsStoppingRestartsWithUpdatedEndpoint() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let manager = try manager(store: store)
    let request = TransferRequest(transferId: "a" + String(repeating: "5", count: 31), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "b2.bin", size: 10, sourceUri: nil)
    let newPin = String(repeating: "de", count: 32)

    try manager.startDownload(request)
    try manager.pause(request.transferId)
    try manager.provideToken(request.transferId, token: "ft1_fresh", endpoint: ["host": "127.0.0.1", "port": 47750, "spkiSha256": newPin])
    Thread.sleep(forTimeInterval: 0.15)

    XCTAssertEqual(eventsLock.withLock { events.filter { $0.0 == .onPaused }.count }, 0)
    XCTAssertEqual(manager.list().first?["state"] as? String, "running")
    let stored = try XCTUnwrap(store.loadAll().first)
    XCTAssertEqual(stored.port, 47750)
    XCTAssertEqual(stored.spkiSha256, newPin)
    try manager.cancel(request.transferId)
    waitForEvent(.onCancelled)
  }

  func testStartupSweepsOldUnreferencedSharedBatchesAndKeepsActiveUploads() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let shared = try temporaryFolder()
    let orphanBatch = shared.appendingPathComponent("old-orphan", isDirectory: true)
    let activeBatch = shared.appendingPathComponent("old-active", isDirectory: true)
    try FileManager.default.createDirectory(at: orphanBatch, withIntermediateDirectories: true)
    try FileManager.default.createDirectory(at: activeBatch, withIntermediateDirectories: true)
    let orphanFile = orphanBatch.appendingPathComponent("orphan.pdf")
    let activeFile = activeBatch.appendingPathComponent("active.pdf")
    try Data("1".utf8).write(to: orphanFile)
    try Data("2".utf8).write(to: activeFile)
    let twoDaysAgo = Date(timeIntervalSinceNow: -2 * 24 * 60 * 60)
    try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: orphanBatch.path)
    try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: activeBatch.path)

    var record = sampleRecord("b" + String(repeating: "0", count: 31), state: .waitingToken)
    record.direction = .upload
    record.sourcePath = activeFile.path
    try store.save(record)

    _ = try manager(store: store, sharedFolder: shared)

    XCTAssertFalse(FileManager.default.fileExists(atPath: orphanBatch.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: activeFile.path))
  }

  func testResumeAfterInterruptionWhileJobIsStoppingForBackgroundLimitRestarts() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let background = NoBackgroundTime()
    let manager = TransferManager(store: store, documentsFolder: try temporaryFolder(), background: background,
                                  policy: RetryPolicy(firstDelay: 0.01, maxDelay: 0.01, maxAttempts: 1000)) { [weak self] event, body in
      guard let self else { return }
      self.eventsLock.withLock { self.events.append((event, body)) }
    }
    let request = TransferRequest(transferId: String(repeating: "6", count: 32), token: "ft1_x", host: "127.0.0.1", port: 47749,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 1,
                                  name: "c.bin", size: 10, sourceUri: nil)

    try manager.startDownload(request)
    background.onExpired?(request.transferId)
    manager.resumeAfterInterruption([.backgroundLimit])
    Thread.sleep(forTimeInterval: 0.15)

    XCTAssertEqual(eventsLock.withLock { events.filter { $0.0 == .onPaused }.count }, 0)
    XCTAssertEqual(manager.list().first?["state"] as? String, "running")
    try manager.cancel(request.transferId)
    waitForEvent(.onCancelled)
  }

  func testProvideTokenAndResumeUpdateAndPersistEndpoint() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    var paused = sampleRecord("7" + String(repeating: "0", count: 31), state: .paused)
    paused.pausedReason = .person
    try store.save(paused)
    let manager = try manager(store: store)
    let pin1 = String(repeating: "cd", count: 32)
    let pin2 = String(repeating: "ef", count: 32)

    XCTAssertEqual(code {
      try manager.provideToken(paused.transferId, token: "ft1_1", endpoint: ["host": "bad host", "port": 48000, "spkiSha256": pin1])
    }, .badInput)
    XCTAssertEqual(code {
      try manager.provideToken(paused.transferId, token: "ft1_1", endpoint: ["host": "192.168.1.9", "port": true, "spkiSha256": pin1])
    }, .badInput)

    try manager.provideToken(paused.transferId, token: "ft1_1", endpoint: ["host": "[fe80::1%en0]", "port": 48001, "spkiSha256": pin1])
    let afterProvide = try XCTUnwrap(store.loadAll().first)
    XCTAssertEqual(afterProvide.host, "fe80::1%en0")
    XCTAssertEqual(afterProvide.port, 48001)
    XCTAssertEqual(afterProvide.spkiSha256, pin1)

    try manager.resume(paused.transferId, token: "ft1_2", endpoint: ["host": "127.0.0.1", "port": 47749, "spkiSha256": pin2])
    let afterResume = try XCTUnwrap(store.loadAll().first)
    XCTAssertEqual(afterResume.host, "127.0.0.1")
    XCTAssertEqual(afterResume.port, 47749)
    XCTAssertEqual(afterResume.spkiSha256, pin2)

    try manager.cancel(paused.transferId)
    waitForEvent(.onCancelled)
  }

  func testDismissSharedDeletesOnlyUnreferencedFilesInsideSharedFolder() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let shared = try temporaryFolder()
    let outsideFolder = try temporaryFolder()
    let outsideFile = outsideFolder.appendingPathComponent("secret.txt")
    try Data("secret".utf8).write(to: outsideFile)

    let dismissedFile = try sharedFile(in: shared)
    let activeBatch = shared.appendingPathComponent("batch-active", isDirectory: true)
    try FileManager.default.createDirectory(at: activeBatch, withIntermediateDirectories: true)
    let activeFile = activeBatch.appendingPathComponent("uploading.pdf")
    try Data("busy".utf8).write(to: activeFile)
    let escapeLink = activeBatch.appendingPathComponent("escape.txt")
    try FileManager.default.createSymbolicLink(at: escapeLink, withDestinationURL: outsideFile)

    var record = sampleRecord("8" + String(repeating: "0", count: 31), state: .paused)
    record.direction = .upload
    record.sourcePath = activeFile.path
    try store.save(record)

    let manager = try manager(store: store, sharedFolder: shared)
    let traversal = shared.appendingPathComponent("batch-1/../../\(outsideFolder.lastPathComponent)/secret.txt")
    manager.dismissShared([
      dismissedFile.absoluteString,
      activeFile.absoluteString,
      outsideFile.absoluteString,
      escapeLink.absoluteString,
      traversal.absoluteString,
      shared.absoluteString,
      "https://example.com/file.pdf",
    ])

    XCTAssertFalse(FileManager.default.fileExists(atPath: dismissedFile.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: dismissedFile.deletingLastPathComponent().path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: activeFile.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: outsideFile.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: shared.path))
  }

  func testClearEmitterOnlyClearsMatchingOwner() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = sampleRecord("9" + String(repeating: "0", count: 31), state: .waitingToken)
    try store.save(record)
    let manager = try manager(store: store)

    let oldModule = NSObject()
    let newModule = NSObject()
    var oldEvents = 0
    var newEvents = 0
    manager.setEmitter(owner: ObjectIdentifier(oldModule)) { _, _ in oldEvents += 1 }
    manager.setEmitter(owner: ObjectIdentifier(newModule)) { _, _ in newEvents += 1 }
    // Old module's OnDestroy runs after new module's OnCreate during a JS reload.
    manager.clearEmitter(for: ObjectIdentifier(oldModule))

    try manager.pause(record.transferId)
    XCTAssertEqual(oldEvents, 0)
    XCTAssertEqual(newEvents, 1)

    manager.clearEmitter(for: ObjectIdentifier(newModule))
    try manager.cancel(record.transferId)
    XCTAssertEqual(newEvents, 1)
  }
}
