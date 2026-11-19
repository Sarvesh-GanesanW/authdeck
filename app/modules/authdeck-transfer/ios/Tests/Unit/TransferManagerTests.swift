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
}
