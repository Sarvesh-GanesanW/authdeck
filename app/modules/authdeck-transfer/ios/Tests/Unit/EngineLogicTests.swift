import XCTest
@testable import AuthdeckTransferEngine

final class ProgressMeterTests: XCTestCase {
  func testReportsAtMostEveryInterval() {
    var meter = ProgressMeter(interval: 0.25, window: 3)
    XCTAssertNotNil(meter.record(bytes: 0, at: 10))
    XCTAssertNil(meter.record(bytes: 100, at: 10.1))
    XCTAssertNotNil(meter.record(bytes: 200, at: 10.3))
    XCTAssertNotNil(meter.record(bytes: 201, at: 10.31, force: true))
  }

  func testSpeedIsOverTheRecentWindow() throws {
    var meter = ProgressMeter(interval: 1, window: 3)
    _ = meter.record(bytes: 0, at: 0)
    _ = meter.record(bytes: 1_000, at: 1)
    _ = meter.record(bytes: 2_000, at: 2)
    // Ten seconds later, the old samples are out of the window: only the new rate counts.
    _ = meter.record(bytes: 2_000, at: 10)
    let speed = try XCTUnwrap(meter.record(bytes: 12_000, at: 11))
    XCTAssertEqual(speed, 10_000, accuracy: 0.001)
  }
}

final class TransferRequestTests: XCTestCase {
  private func request(_ change: (inout TransferRequest) -> Void = { _ in }) -> TransferRequest {
    var request = TransferRequest(transferId: String(repeating: "0123456789abcdef", count: 2), token: "ft1_abc", host: "192.168.1.5", port: 47475,
                                  spkiSha256: String(repeating: "ab", count: 32), chunkSize: 16 * 1024 * 1024, connections: 4,
                                  name: "photo.jpg", size: 1000, sourceUri: "file:///tmp/photo.jpg")
    change(&request)
    return request
  }

  private func assertBadInput(_ change: (inout TransferRequest) -> Void, file: StaticString = #filePath, line: UInt = #line) {
    XCTAssertThrowsError(try request(change).validated(isUpload: true), file: file, line: line) {
      XCTAssertEqual(($0 as? TransferFailure)?.code, .badInput, file: file, line: line)
    }
  }

  func testAValidRequestPasses() throws {
    let valid = try request().validated(isUpload: true)
    XCTAssertEqual(valid.port, 47475)
    XCTAssertEqual(valid.sourceURL?.path, "/tmp/photo.jpg")
  }

  func testEachBadFieldIsRefused() {
    assertBadInput { $0.transferId = "ABC" }
    assertBadInput { $0.token = "" }
    assertBadInput { $0.token = "ft1_a\r\nX-Evil: 1" }
    assertBadInput { $0.host = " " }
    assertBadInput { $0.host = "bad host" }
    assertBadInput { $0.host = "192.168.1.5:8080" }
    assertBadInput { $0.host = "user@192.168.1.5" }
    assertBadInput { $0.host = "192.168.1.5?q=1" }
    assertBadInput { $0.host = "192.168.1.5#frag" }
    assertBadInput { $0.host = "[192.168.1.5]" }
    assertBadInput { $0.host = "[::1" }
    assertBadInput { $0.host = "fe80::1%" }
    assertBadInput { $0.host = "[fe80::1%25]" }
    assertBadInput { $0.port = 0 }
    assertBadInput { $0.port = 70000 }
    assertBadInput { $0.spkiSha256 = "short" }
    assertBadInput { $0.chunkSize = 1000 }
    assertBadInput { $0.chunkSize = Double(1024 * 1024 - 1) }
    assertBadInput { $0.chunkSize = Double(64 * 1024 * 1024 + 1) }
    assertBadInput { $0.chunkSize = 16 * 1024 * 1024 + 0.5 }
    assertBadInput { $0.connections = 9 }
    assertBadInput { $0.connections = 0 }
    assertBadInput { $0.size = -1 }
    assertBadInput { $0.size = 1.5 }
    assertBadInput { $0.size = Double((Int64(1) << 40) + 1) }
    assertBadInput { $0.name = "." }
    assertBadInput { $0.name = ".." }
    assertBadInput { $0.name = "../x" }
    assertBadInput { $0.name = "a\\b" }
    assertBadInput { $0.name = "a\0b" }
    assertBadInput { $0.name = String(repeating: "a", count: 256) }
    assertBadInput { $0.sourceUri = "content://media/1" }
    assertBadInput { $0.sourceUri = nil }
  }

  func testLocalNetworkHostsAndIPv6ZoneIdsNormalizeAndBuildValidURLs() throws {
    let oneTiB = Double(Int64(1) << 40)
    let validMax = try request { $0.size = oneTiB }.validated(isUpload: false)
    XCTAssertEqual(validMax.size, Int64(1) << 40)

    let cases: [(input: String, normalized: String, expectedAuthority: String)] = [
      ("192.168.1.5", "192.168.1.5", "192.168.1.5:47475"),
      ("my-mac.local", "my-mac.local", "my-mac.local:47475"),
      ("::1", "::1", "[::1]:47475"),
      ("[::1]", "::1", "[::1]:47475"),
      ("fe80::1%en0", "fe80::1%en0", "[fe80::1%25en0]:47475"),
      ("[fe80::1%en0]", "fe80::1%en0", "[fe80::1%25en0]:47475"),
      ("[fe80::1%25en0]", "fe80::1%en0", "[fe80::1%25en0]:47475"),
    ]
    for item in cases {
      let valid = try request { $0.host = item.input }.validated(isUpload: false)
      XCTAssertEqual(valid.host, item.normalized, item.input)
      let endpoint = AgentEndpoint(host: valid.host, port: valid.port, pin: valid.pin, transferId: valid.transferId, connections: 1)
      let url = try endpoint.url(suffix: "/chunks/0")
      XCTAssertEqual(url.absoluteString, "https://\(item.expectedAuthority)/ft/v1/transfers/\(valid.transferId)/chunks/0")
    }
  }

  func testADownloadNeedsNoSource() throws {
    XCTAssertNil(try request { $0.sourceUri = nil }.validated(isUpload: false).sourceURL)
  }
}

final class JobControlTests: XCTestCase {
  func testTwoWorkersRefusedTheSameTokenAskForOneNewToken() throws {
    var asked = 0
    let control = JobControl(token: "t1") { asked += 1 }
    control.tokenRefused("t1")
    control.tokenRefused("t1")
    XCTAssertEqual(asked, 1)
    control.provide("t2")
    XCTAssertEqual(try control.currentToken(), "t2")
  }

  func testARefusalOfAnOldTokenKeepsTheNewOne() throws {
    var asked = 0
    let control = JobControl(token: "t2") { asked += 1 }
    control.tokenRefused("t1")
    XCTAssertEqual(asked, 0)
    XCTAssertEqual(try control.currentToken(), "t2")
  }

  func testAWorkerWaitingForATokenWakesWhenOneArrives() throws {
    let control = JobControl(token: nil) {}
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { control.provide("fresh") }
    XCTAssertEqual(try control.currentToken(), "fresh")
  }

  func testAPauseEndsABackoffSleepAtOnce() {
    let control = JobControl(token: "t") {}
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { control.stop(.person) }
    let started = Date()
    XCTAssertThrowsError(try control.sleep(10)) { XCTAssertEqual(($0 as? JobStopped)?.reason, .person) }
    XCTAssertLessThan(Date().timeIntervalSince(started), 2)
  }

  func testAPauseWinsOverAnAbort() {
    let control = JobControl(token: "t") {}
    control.abort()
    control.stop(.cancel)
    XCTAssertEqual(control.stopReason, .cancel)
  }

  func testCancelOverridesPauseAndPauseCannotOverrideCancel() {
    let control = JobControl(token: "t") {}
    control.stop(.backgroundLimit)
    XCTAssertEqual(control.stopReason, .backgroundLimit)
    control.stop(.cancel)
    XCTAssertEqual(control.stopReason, .cancel)
    control.stop(.person)
    XCTAssertEqual(control.stopReason, .cancel)
  }

  func testStopIfRunningDoesNotOverrideAbortOrPause() {
    let aborted = JobControl(token: "t") {}
    aborted.abort()
    aborted.stopIfRunning(.network)
    XCTAssertNil(aborted.stopReason)
    XCTAssertTrue(aborted.isHalted)

    let running = JobControl(token: "t") {}
    running.stopIfRunning(.network)
    XCTAssertEqual(running.stopReason, .network)
  }
}

final class ChunkPumpTests: XCTestCase {
  func testStopUnblocksFullBufferWhenInputWasNeverOpenedAndJoinsBeforeClose() throws {
    let folder = try temporaryFolder()
    let file = folder.appendingPathComponent("chunk.bin")
    let length = 3 * 1024 * 1024
    try Data(repeating: 0x5A, count: length).write(to: file)
    let fd = open(file.path, O_RDONLY)
    XCTAssertGreaterThanOrEqual(fd, 0)
    var fdClosed = false
    defer { if !fdClosed { close(fd) } }

    let lock = NSLock()
    var stopped = false
    var callbacksAfterStop = 0
    let pump = ChunkPump(fd: fd, offset: 0, length: length) { _ in
      lock.withLock {
        if stopped { callbacksAfterStop += 1 }
      }
    }
    // Let the pump fill the 1 MiB bound stream buffer and wait for its reader.
    Thread.sleep(forTimeInterval: 0.05)

    let started = Date()
    pump.stop()
    lock.withLock { stopped = true }
    close(fd)
    fdClosed = true

    XCTAssertLessThan(Date().timeIntervalSince(started), 2)
    Thread.sleep(forTimeInterval: 0.05)
    XCTAssertEqual(lock.withLock { callbacksAfterStop }, 0)
    // URLSession may still be on its way to it, and ends the app when somebody else was there first.
    XCTAssertEqual(pump.input.streamStatus, .notOpen)
  }

  func testNormalCompletionThenStopDoesNotDeadlock() throws {
    let folder = try temporaryFolder()
    let file = folder.appendingPathComponent("small.bin")
    let payload = Data((0..<(256 * 1024)).map { UInt8(truncatingIfNeeded: $0) })
    try payload.write(to: file)
    let fd = open(file.path, O_RDONLY)
    XCTAssertGreaterThanOrEqual(fd, 0)
    defer { close(fd) }

    let pump = ChunkPump(fd: fd, offset: 0, length: payload.count) { _ in }
    pump.input.open()
    var received = Data()
    var buf = [UInt8](repeating: 0, count: 64 * 1024)
    while true {
      let n = pump.input.read(&buf, maxLength: buf.count)
      if n <= 0 { break }
      received.append(contentsOf: buf[0..<n])
    }
    let expectedHash = try hashFileRange(fd: fd, offset: 0, length: payload.count)
    XCTAssertEqual(received, payload)
    XCTAssertEqual(try pump.sha256(), expectedHash)
    pump.stop()
    pump.stop()
  }
}

final class SharedInboxTests: XCTestCase {
  private func writeBatch(in inbox: URL, files: [String: String], manifest: String?) throws -> URL {
    let batch = inbox.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: true)
    for (name, content) in files { try Data(content.utf8).write(to: batch.appendingPathComponent(name)) }
    if let manifest { try Data(manifest.utf8).write(to: batch.appendingPathComponent("manifest.json")) }
    return batch
  }

  func testAFinishedBatchIsTakenOnceAndMovedIntoTheApp() throws {
    let root = try temporaryFolder()
    let inbox = SharedInbox(inbox: root.appendingPathComponent("group"), destination: root.appendingPathComponent("app"))
    _ = try writeBatch(in: root.appendingPathComponent("group"), files: ["1.pdf": "hello"],
                       manifest: #"{"items":[{"file":"1.pdf","name":"Report.pdf","mimeType":"application/pdf"}]}"#)

    let items = try inbox.take()

    XCTAssertEqual(items.count, 1)
    XCTAssertEqual(items[0].name, "Report.pdf")
    XCTAssertEqual(items[0].size, 5)
    XCTAssertEqual(items[0].mimeType, "application/pdf")
    XCTAssertTrue(items[0].url.path.hasPrefix(root.appendingPathComponent("app").path))
    XCTAssertEqual(try String(contentsOf: items[0].url), "hello")
    XCTAssertEqual(try inbox.take(), [])
  }

  func testABatchStillBeingWrittenIsLeftAlone() throws {
    let root = try temporaryFolder()
    let inbox = SharedInbox(inbox: root.appendingPathComponent("group"), destination: root.appendingPathComponent("app"))
    let batch = try writeBatch(in: root.appendingPathComponent("group"), files: ["1.pdf": "hello"], manifest: nil)

    XCTAssertEqual(try inbox.take(), [])
    XCTAssertTrue(FileManager.default.fileExists(atPath: batch.path))
  }

  func testManifestNamesThatLeaveTheBatchAreSkipped() throws {
    let root = try temporaryFolder()
    let inbox = SharedInbox(inbox: root.appendingPathComponent("group"), destination: root.appendingPathComponent("app"))
    _ = try writeBatch(in: root.appendingPathComponent("group"), files: ["ok.txt": "x"],
                       manifest: #"{"items":[{"file":"../../secret"},{"file":"ok.txt","name":"../evil"},{"nope":1}]}"#)

    let items = try inbox.take()

    XCTAssertEqual(items.map(\.name), ["ok.txt"])
  }

  func testWithoutAnAppGroupNothingIsShared() throws {
    XCTAssertEqual(try SharedInbox(inbox: nil, destination: try temporaryFolder()).take(), [])
  }

  func testTakeExcludesDestinationFromBackup() throws {
    let root = try temporaryFolder()
    let destination = root.appendingPathComponent("app", isDirectory: true)
    let inbox = SharedInbox(inbox: root.appendingPathComponent("group"), destination: destination)
    _ = try writeBatch(in: root.appendingPathComponent("group"), files: ["1.pdf": "hello"],
                       manifest: #"{"items":[{"file":"1.pdf","name":"Report.pdf"}]}"#)

    _ = try inbox.take()

    XCTAssertEqual(try destination.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
  }

  func testSweepDeletesOldUnreferencedBatchesAndPreservesFreshOrActiveOnes() throws {
    let shared = try temporaryFolder()
    let oldUnreferenced = shared.appendingPathComponent("old-orphan", isDirectory: true)
    let oldMixed = shared.appendingPathComponent("old-mixed", isDirectory: true)
    let fresh = shared.appendingPathComponent("fresh", isDirectory: true)
    for dir in [oldUnreferenced, oldMixed, fresh] {
      try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    let orphanFile = oldUnreferenced.appendingPathComponent("orphan.pdf")
    let activeFile = oldMixed.appendingPathComponent("active.pdf")
    let staleSibling = oldMixed.appendingPathComponent("stale.pdf")
    let freshFile = fresh.appendingPathComponent("fresh.pdf")
    for file in [orphanFile, activeFile, staleSibling, freshFile] {
      try Data("x".utf8).write(to: file)
    }
    let twoDaysAgo = Date(timeIntervalSinceNow: -2 * 24 * 60 * 60)
    try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: oldUnreferenced.path)
    try FileManager.default.setAttributes([.modificationDate: twoDaysAgo], ofItemAtPath: oldMixed.path)

    sweepSharedFolder(in: shared, keepingPaths: [activeFile.path])

    XCTAssertFalse(FileManager.default.fileExists(atPath: oldUnreferenced.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: activeFile.path))
    XCTAssertFalse(FileManager.default.fileExists(atPath: staleSibling.path))
    XCTAssertTrue(FileManager.default.fileExists(atPath: freshFile.path))
  }
}
