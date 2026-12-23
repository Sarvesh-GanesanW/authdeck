import XCTest
@testable import AuthdeckTransferEngine

final class UploadSourceTests: XCTestCase {
  private func uploadRecord(path: String?, bookmark: Data?) -> StoredTransfer {
    var record = sampleRecord()
    record.direction = .upload
    record.sourcePath = path
    record.sourceBookmark = bookmark
    return record
  }

  private func read(_ source: OpenedSource) -> String {
    var buffer = [UInt8](repeating: 0, count: 64)
    let count = Darwin.read(source.fd, &buffer, buffer.count)
    return String(decoding: buffer.prefix(max(0, count)), as: UTF8.self)
  }

  func testTheBookmarkFindsAFileThatMoved() throws {
    let folder = try temporaryFolder()
    let original = folder.appendingPathComponent("picked.txt")
    try Data("picked bytes".utf8).write(to: original)
    let bookmark = try XCTUnwrap(sourceBookmark(for: original))
    let moved = folder.appendingPathComponent("renamed.txt")
    try FileManager.default.moveItem(at: original, to: moved)

    let source = try openUploadSource(uploadRecord(path: original.path, bookmark: bookmark))
    defer { source.close() }

    XCTAssertEqual(source.url.resolvingSymlinksInPath().path, moved.resolvingSymlinksInPath().path)
    XCTAssertEqual(read(source), "picked bytes")
  }

  func testWithoutABookmarkThePathIsUsed() throws {
    let file = try temporaryFolder().appendingPathComponent("cached.txt")
    try Data("cached".utf8).write(to: file)

    let source = try openUploadSource(uploadRecord(path: file.path, bookmark: nil))
    defer { source.close() }

    XCTAssertEqual(read(source), "cached")
  }

  func testABookmarkThatNoLongerResolvesFallsBackToThePath() throws {
    let file = try temporaryFolder().appendingPathComponent("still-here.txt")
    try Data("here".utf8).write(to: file)

    let source = try openUploadSource(uploadRecord(path: file.path, bookmark: Data("not a bookmark".utf8)))
    defer { source.close() }

    XCTAssertEqual(read(source), "here")
  }

  func testAFileThatIsGoneIsUnreadable() throws {
    let folder = try temporaryFolder()
    let file = folder.appendingPathComponent("gone.txt")
    try Data("x".utf8).write(to: file)
    let bookmark = sourceBookmark(for: file)
    try FileManager.default.removeItem(at: file)

    XCTAssertThrowsError(try openUploadSource(uploadRecord(path: file.path, bookmark: bookmark))) {
      XCTAssertEqual(($0 as? TransferFailure)?.code, .sourceUnreadable)
    }
  }

  func testTheBookmarkSurvivesASaveAndALoad() throws {
    let store = try TransferStore(folder: try temporaryFolder())
    let record = uploadRecord(path: "/tmp/x", bookmark: Data([1, 2, 3]))
    try store.save(record)

    XCTAssertEqual(store.loadAll().first?.sourceBookmark, Data([1, 2, 3]))
  }

  func testOnlyFilesInABatchOfTheSharedFolderCountAsShared() throws {
    let shared = URL(fileURLWithPath: "/data/AuthDeckShared", isDirectory: true)

    XCTAssertEqual(sharedBatchFolder(containing: URL(fileURLWithPath: "/data/AuthDeckShared/b1/a.pdf"), in: shared)?.path, "/data/AuthDeckShared/b1")
    XCTAssertNil(sharedBatchFolder(containing: URL(fileURLWithPath: "/data/AuthDeckShared/a.pdf"), in: shared))
    XCTAssertNil(sharedBatchFolder(containing: URL(fileURLWithPath: "/data/AuthDeckShared/b1/../../a.pdf"), in: shared))
    XCTAssertNil(sharedBatchFolder(containing: URL(fileURLWithPath: "/data/Other/b1/a.pdf"), in: shared))
  }
}
