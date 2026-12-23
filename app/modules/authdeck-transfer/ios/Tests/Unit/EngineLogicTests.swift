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
    assertBadInput { $0.port = 0 }
    assertBadInput { $0.port = 70000 }
    assertBadInput { $0.spkiSha256 = "short" }
    assertBadInput { $0.chunkSize = 1000 }
    assertBadInput { $0.chunkSize = 16 * 1024 * 1024 + 0.5 }
    assertBadInput { $0.connections = 9 }
    assertBadInput { $0.connections = 0 }
    assertBadInput { $0.size = -1 }
    assertBadInput { $0.size = 1.5 }
    assertBadInput { $0.name = "../x" }
    assertBadInput { $0.sourceUri = "content://media/1" }
    assertBadInput { $0.sourceUri = nil }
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
}
