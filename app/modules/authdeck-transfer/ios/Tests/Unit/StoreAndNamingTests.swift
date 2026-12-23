import XCTest
@testable import AuthdeckTransferEngine

func temporaryFolder(_ name: String = #function) throws -> URL {
  let folder = FileManager.default.temporaryDirectory.appendingPathComponent("authdeck-tests-\(UUID().uuidString)", isDirectory: true)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  return folder
}

func sampleRecord(_ id: String = String(repeating: "a", count: 32), state: TransferState = .running) -> StoredTransfer {
  StoredTransfer(transferId: id, direction: .download, name: "photo.jpg", size: 40, chunkSize: 16, connections: 4, host: "192.168.1.5",
                 port: 47475, spkiSha256: String(repeating: "0", count: 64), state: state, updatedAt: 1)
}

final class TransferStoreTests: XCTestCase {
  func testARecordSurvivesASaveAndALoad() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    var record = sampleRecord()
    record.chunkSha256 = [0: "aa", 2: "cc"]
    record.pausedReason = .backgroundLimit
    try store.save(record)

    XCTAssertEqual(try TransferStore(folder: store.folder).loadAll(), [record])
  }

  func testRemoveDeletesTheRecordAndThePartialFile() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = sampleRecord()
    try store.save(record)
    try Data([1, 2, 3]).write(to: store.partFile(record.transferId))

    store.remove(record.transferId)

    XCTAssertEqual(store.loadAll(), [])
    XCTAssertFalse(FileManager.default.fileExists(atPath: store.partFile(record.transferId).path))
  }

  func testAnUnreadableRecordIsSkipped() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    try store.save(sampleRecord())
    try Data("{".utf8).write(to: store.folder.appendingPathComponent("broken.json"))

    XCTAssertEqual(store.loadAll().count, 1)
  }

  func testTheFolderIsExcludedFromBackup() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    XCTAssertEqual(try store.folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true)
  }

  func testJsRecordCountsDoneChunksAndHasNoToken() {
    var record = sampleRecord()
    record.chunkSha256 = [0: "aa", 2: "cc"]
    let js = record.jsRecord

    XCTAssertEqual(js["bytesDone"] as? Int64, 16 + 8)
    XCTAssertEqual(js["state"] as? String, "running")
    XCTAssertNil(js["token"])
    XCTAssertNil(js["savedUri"])
  }

  func testADoneDownloadReportsItsSavedUri() {
    var record = sampleRecord(state: .done)
    record.savedPath = "/tmp/Documents/photo.jpg"

    XCTAssertEqual(record.jsRecord["savedUri"] as? String, "file:///tmp/Documents/photo.jpg")
    XCTAssertEqual(record.jsRecord["bytesDone"] as? Int64, 40)
  }
}

final class FileNamingTests: XCTestCase {
  func testCollisionsAreNumberedBeforeTheExtension() {
    XCTAssertEqual(candidateName("photo.jpg", attempt: 0), "photo.jpg")
    XCTAssertEqual(candidateName("photo.jpg", attempt: 1), "photo (1).jpg")
    XCTAssertEqual(candidateName("archive.tar.gz", attempt: 2), "archive.tar (2).gz")
    XCTAssertEqual(candidateName("README", attempt: 1), "README (1)")
    XCTAssertEqual(candidateName(".profile", attempt: 1), ".profile (1)")
  }

  func testPlacingNeverReplacesAFile() throws {
    let folder = try temporaryFolder()
    try Data("first".utf8).write(to: folder.appendingPathComponent("a.txt"))
    try Data("second".utf8).write(to: folder.appendingPathComponent("a (1).txt"))
    let part = folder.appendingPathComponent("x.part")
    try Data("third".utf8).write(to: part)

    let placed = try placeWithoutOverwrite(part: part, folder: folder, name: "a.txt")

    XCTAssertEqual(placed.lastPathComponent, "a (2).txt")
    XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("a.txt")), "first")
    XCTAssertEqual(try String(contentsOf: folder.appendingPathComponent("a (1).txt")), "second")
    XCTAssertEqual(try String(contentsOf: placed), "third")
    XCTAssertFalse(FileManager.default.fileExists(atPath: part.path))
  }

  func testOnlyPlainNamesAreAccepted() {
    XCTAssertTrue(isPlainFileName("report final.pdf"))
    XCTAssertFalse(isPlainFileName(""))
    XCTAssertFalse(isPlainFileName("."))
    XCTAssertFalse(isPlainFileName(".."))
    XCTAssertFalse(isPlainFileName("../etc/passwd"))
    XCTAssertFalse(isPlainFileName("a/b"))
    XCTAssertFalse(isPlainFileName("a\\b"))
    XCTAssertFalse(isPlainFileName("a\0b"))
    XCTAssertFalse(isPlainFileName(String(repeating: "x", count: 256)))
    XCTAssertFalse(isPlainFileName(String(repeating: "é", count: 128)))
  }

  func testCandidateNameTruncatesLongUTF8StemsTo255Bytes() throws {
    let asciiMax = String(repeating: "a", count: 251) + ".jpg"
    XCTAssertEqual(asciiMax.utf8.count, 255)
    let first = candidateName(asciiMax, attempt: 1)
    let last = candidateName(asciiMax, attempt: 9999)
    XCTAssertEqual(first.utf8.count, 255)
    XCTAssertTrue(first.hasSuffix(" (1).jpg"))
    XCTAssertEqual(last.utf8.count, 255)
    XCTAssertTrue(last.hasSuffix(" (9999).jpg"))

    let accentMax = String(repeating: "é", count: 125) + ".txt"
    let accentCandidate = candidateName(accentMax, attempt: 12)
    XCTAssertLessThanOrEqual(accentCandidate.utf8.count, 255)
    XCTAssertTrue(accentCandidate.hasSuffix(" (12).txt"))

    let emojiMax = String(repeating: "😀", count: 63) + "z"
    let emojiCandidate = candidateName(emojiMax, attempt: 3)
    XCTAssertLessThanOrEqual(emojiCandidate.utf8.count, 255)
    XCTAssertTrue(emojiCandidate.hasSuffix(" (3)"))

    let hugeExt = "a." + String(repeating: "x", count: 253)
    let hugeExtCandidate = candidateName(hugeExt, attempt: 1)
    XCTAssertLessThanOrEqual(hugeExtCandidate.utf8.count, 255)
    XCTAssertTrue(hugeExtCandidate.hasSuffix(" (1)"))

    // Real filesystem placement of a colliding 255-byte name succeeds without ENAMETOOLONG.
    let folder = try temporaryFolder()
    try Data("old".utf8).write(to: folder.appendingPathComponent(asciiMax))
    let part = folder.appendingPathComponent("x.part")
    try Data("new".utf8).write(to: part)
    let placed = try placeWithoutOverwrite(part: part, folder: folder, name: asciiMax)
    XCTAssertEqual(placed.lastPathComponent, first)
  }
}
