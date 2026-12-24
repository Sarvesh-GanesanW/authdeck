import Foundation

/// A bookmark to the file an upload sends, made while the app may read it. A file picked in the
/// Files app arrives as a security-scoped URL whose permission ends with the process; the bookmark
/// carries that permission across a restart, and it also follows the file if it was moved.
/// Nil when the system can't make one: the upload then reopens by path only.
func sourceBookmark(for url: URL) -> Data? {
  do {
    return try url.bookmarkData(options: .minimalBookmark, includingResourceValuesForKeys: nil, relativeTo: nil)
  } catch {
    transferLog.error("no bookmark for the upload's file: \((error as NSError).code)")
    return nil
  }
}

/// An upload's file, open for reading. It holds the file's security scope (when it has one) for as
/// long as the descriptor is open; `close()` gives both back.
final class OpenedSource {
  let fd: Int32
  /// Where the file is now, which differs from the record's path when the bookmark followed a move.
  let url: URL
  /// A fresh bookmark when the stored one was stale; the record should keep this one.
  let renewedBookmark: Data?
  private let isScoped: Bool

  fileprivate init(fd: Int32, url: URL, renewedBookmark: Data?, isScoped: Bool) {
    self.fd = fd
    self.url = url
    self.renewedBookmark = renewedBookmark
    self.isScoped = isScoped
  }

  func close() {
    Darwin.close(fd)
    if isScoped { url.stopAccessingSecurityScopedResource() }
  }
}

/// Opens the record's file read-only: through its bookmark when it has one, else by path. Throws
/// `source_unreadable` when neither leads to a readable file.
func openUploadSource(_ record: StoredTransfer) throws -> OpenedSource {
  let (url, isStale) = try locateSource(record)
  let isScoped = url.startAccessingSecurityScopedResource()
  let fd = open(url.path, O_RDONLY)
  guard fd >= 0 else {
    if isScoped { url.stopAccessingSecurityScopedResource() }
    throw TransferFailure(.sourceUnreadable, "Can't read the file to send any more. Pick it again.")
  }
  let renewed = isStale ? sourceBookmark(for: url) : nil
  return OpenedSource(fd: fd, url: url, renewedBookmark: renewed, isScoped: isScoped)
}

/// The file was written to since its first chunk was read, or it is a new copy: every chunk in `sent`
/// has to be in it still. Half of an old file and half of a new one is neither.
func checkStillSame(fd: Int32, layout: ChunkLayout, sent: [Int: String]) throws {
  for (index, sha256) in sent {
    guard try hashFileRange(fd: fd, offset: layout.offset(of: index), length: layout.length(of: index)) == sha256 else {
      throw TransferFailure(.sourceChanged, "The file changed while it was being sent. Send it again.")
    }
  }
}

private func locateSource(_ record: StoredTransfer) throws -> (url: URL, isStale: Bool) {
  if let bookmark = record.sourceBookmark {
    var isStale = false
    if let url = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &isStale) {
      return (url, isStale)
    }
  }
  guard let path = record.sourcePath else { throw TransferFailure(.sourceUnreadable, "The file to send is missing. Pick it again.") }
  return (URL(fileURLWithPath: path), false)
}
