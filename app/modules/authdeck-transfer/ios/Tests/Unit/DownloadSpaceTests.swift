import XCTest
@testable import AuthdeckTransferEngine

private let mib: Int64 = 1024 * 1024

private func downloadRecord(_ letter: Character, size: Int64, state: TransferState = .running, direction: TransferDirection = .download,
                    chunksDone: Int = 0) -> StoredTransfer {
  var record = sampleRecord(String(repeating: letter, count: 32), state: state)
  record.direction = direction
  record.size = size
  record.chunkSize = Int(mib)
  record.chunkSha256 = Dictionary(uniqueKeysWithValues: (0..<chunksDone).map { ($0, "aa") })
  return record
}

private func refusal(_ call: () throws -> Void) -> TransferErrorCode? {
  do {
    try call()
    return nil
  } catch {
    return (error as? TransferFailure)?.code
  }
}

/// The space check alone: what counts against a download's free space.
final class DownloadSpaceTests: XCTestCase {
  func testTheReserveIs256MiB() {
    XCTAssertEqual(downloadSpaceReserve, 256 * mib)
  }

  func testADownloadThatFitsAloneIsRefusedWhenAnotherOpenOneNeedsTheSameBytes() {
    let candidate = downloadRecord("b", size: 600 * mib)
    XCTAssertNil(refusal { try checkDownloadSpace(for: candidate, among: [], free: 1000 * mib) })
    XCTAssertEqual(refusal { try checkDownloadSpace(for: candidate, among: [downloadRecord("a", size: 600 * mib)], free: 1000 * mib) },
                   .insufficientSpace)
  }

  func testPausedAndWaitingDownloadsCountButFinishedOnesAndUploadsDoNot() {
    let others = [
      downloadRecord("p", size: 100 * mib, state: .paused), downloadRecord("w", size: 100 * mib, state: .waitingToken),
      downloadRecord("d", size: 900 * mib, state: .done), downloadRecord("f", size: 900 * mib, state: .failed),
      downloadRecord("c", size: 900 * mib, state: .cancelled), downloadRecord("u", size: 900 * mib, direction: .upload),
    ]
    let candidate = downloadRecord("b", size: 100 * mib)
    let exact = 300 * mib + downloadSpaceReserve
    XCTAssertNil(refusal { try checkDownloadSpace(for: candidate, among: others, free: exact) })
    XCTAssertEqual(refusal { try checkDownloadSpace(for: candidate, among: others, free: exact - 1) }, .insufficientSpace)
  }

  func testOnlyBytesStillToWriteCountAndTheCandidateOnce() {
    let halfDone = downloadRecord("p", size: 400 * mib, state: .paused, chunksDone: 300)
    let resumed = downloadRecord("b", size: 100 * mib, state: .paused, chunksDone: 60)
    let exact = 140 * mib + downloadSpaceReserve
    XCTAssertNil(refusal { try checkDownloadSpace(for: resumed, among: [halfDone, resumed], free: exact) })
    XCTAssertEqual(refusal { try checkDownloadSpace(for: resumed, among: [halfDone, resumed], free: exact - 1) }, .insufficientSpace)
  }

  func testUnknownFreeSpaceLetsTheWriteDecide() {
    XCTAssertNil(refusal { try checkDownloadSpace(for: downloadRecord("b", size: 900 * mib), among: [downloadRecord("a", size: 900 * mib)], free: nil) })
  }
}

/// The manager runs the check on every start and resume, together with the start.
final class DownloadSpaceManagerTests: XCTestCase {
  private var events: [(TransferEvent, [String: Any])] = []
  private let eventsLock = NSLock()

  private func manager(store: TransferStore, free: Int64) throws -> TransferManager {
    TransferManager(store: store, documentsFolder: try temporaryFolder(), background: NoBackgroundTime(),
                    policy: RetryPolicy(firstDelay: 0.01, maxDelay: 0.01, maxAttempts: 1000), freeBytes: { _ in free }) { [weak self] event, body in
      guard let self else { return }
      self.eventsLock.withLock { self.events.append((event, body)) }
    }
  }

  /// A download request to a port nothing listens on: an admitted job keeps retrying until cancelled.
  private func downloadRequest(_ letter: Character, size: Int64) -> TransferRequest {
    TransferRequest(transferId: String(repeating: letter, count: 32), token: "ft1_x", host: "127.0.0.1", port: 47789,
                    spkiSha256: String(repeating: "ab", count: 32), chunkSize: Double(mib), connections: 1, name: "\(letter).bin",
                    size: Double(size), sourceUri: nil)
  }

  private func state(_ manager: TransferManager, _ letter: Character) -> String? {
    manager.list().first { $0["transferId"] as? String == String(repeating: letter, count: 32) }?["state"] as? String
  }

  func testAStartIsRefusedWhenAPausedDownloadNeedsTheSpaceAndLeavesNoRecord() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    var paused = downloadRecord("a", size: 600 * mib, state: .paused)
    paused.pausedReason = .person
    try store.save(paused)
    let manager = try manager(store: store, free: 1000 * mib)

    XCTAssertEqual(refusal { try manager.startDownload(downloadRequest("b", size: 600 * mib)) }, .insufficientSpace)
    XCTAssertNil(state(manager, "b"))
    XCTAssertEqual(store.loadAll().map(\.transferId), [paused.transferId])
  }

  func testResumingAPausedDownloadChecksAgain() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    for letter: Character in ["a", "b"] {
      var paused = downloadRecord(letter, size: 600 * mib, state: .paused)
      paused.pausedReason = .person
      try store.save(paused)
    }
    let manager = try manager(store: store, free: 1000 * mib)

    XCTAssertEqual(refusal { try manager.resume(String(repeating: "b", count: 32), token: "ft1_x") }, .insufficientSpace)
    XCTAssertEqual(state(manager, "b"), "paused", "a refused resume starts nothing")
  }

  func testAWaitingDownloadIsCheckedWhenItsTokenArrives() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    try store.save(downloadRecord("a", size: 600 * mib, state: .running))
    try store.save(downloadRecord("b", size: 600 * mib, state: .waitingToken))
    let manager = try manager(store: store, free: 1000 * mib)

    XCTAssertEqual(refusal { try manager.provideToken(String(repeating: "b", count: 32), token: "ft1_x") }, .insufficientSpace)
    XCTAssertEqual(state(manager, "b"), "waiting-token")
  }

  func testTwoStartsAtOnceCannotBothPassOnTheSameBytes() throws {
    let manager = try manager(store: try TransferStore(folder: try temporaryFolder()), free: 900 * mib)
    let outcomes = NSMutableArray()
    let group = DispatchGroup()
    for letter: Character in ["c", "d"] {
      DispatchQueue.global().async(group: group) {
        let code = refusal { try manager.startDownload(self.downloadRequest(letter, size: 500 * mib)) }
        outcomes.add(code?.rawValue ?? "admitted")
      }
    }
    group.wait()
    XCTAssertEqual((outcomes as? [String])?.sorted(), ["admitted", "insufficient_space"])
    for letter: Character in ["c", "d"] { try? manager.cancel(String(repeating: letter, count: 32)) }
  }

  func testAnAutomaticResumeThatDoesNotFitFailsAndTheOtherCarriesOn() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let ids = ["a", "b"].map { String(repeating: $0, count: 32) }
    for letter: Character in ["a", "b"] {
      var paused = downloadRecord(letter, size: 600 * mib, state: .paused)
      paused.pausedReason = .person
      try store.save(paused)
    }
    let manager = try manager(store: store, free: 1000 * mib)

    manager.resumeAfterInterruption([.person])

    let deadline = Date(timeIntervalSinceNow: 5)
    while Date() < deadline, !eventsLock.withLock({ events.contains { $0.0 == .onFailed } }) { Thread.sleep(forTimeInterval: 0.01) }
    let failures = eventsLock.withLock { events.filter { $0.0 == .onFailed }.map(\.1) }
    XCTAssertEqual(failures.count, 1, "the first resume fits once the other has failed")
    XCTAssertEqual(failures.first?["code"] as? String, "insufficient_space")
    let failedId = try XCTUnwrap(failures.first?["transferId"] as? String)
    XCTAssertEqual(manager.list().first { $0["transferId"] as? String == failedId }?["state"] as? String, "failed")
    for id in ids where id != failedId { try? manager.cancel(id) }
  }
}
