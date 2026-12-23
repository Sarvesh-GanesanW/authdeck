import Foundation

private let maxCollisionSuffix = 9999
private let maxNameBytes = 255

/// True for one plain file name: not empty, no separator (`/` or `\`) or NUL, not `.` or `..`, at
/// most 255 UTF-8 bytes. The agent sanitizes names already; this keeps a bad one from leaving Documents.
func isPlainFileName(_ name: String) -> Bool {
  guard !name.isEmpty, name != ".", name != "..", name.utf8.count <= maxNameBytes else { return false }
  return name.utf8.allSatisfy { $0 != 0 && $0 != UInt8(ascii: "/") && $0 != UInt8(ascii: "\\") }
}

/// "name.ext" for attempt 0, then "name (1).ext", "name (2).ext", ...
/// Truncates the stem on a UTF-8 boundary when needed so the result is always <= 255 UTF-8 bytes.
func candidateName(_ name: String, attempt: Int) -> String {
  guard attempt > 0 else { return name }
  let suffix = " (\(attempt))"
  let ext = (name as NSString).pathExtension
  // ".profile" has no stem to keep apart from its extension: number the whole name.
  let hasStem = !ext.isEmpty && name.count > ext.count + 1
  if hasStem {
    let dotExt = ".\(ext)"
    let stem = String(name.dropLast(ext.count + 1))
    let stemBudget = maxNameBytes - suffix.utf8.count - dotExt.utf8.count
    if stemBudget > 0 {
      let clippedStem = truncateUTF8(stem, maxBytes: stemBudget)
      if !clippedStem.isEmpty {
        return "\(clippedStem)\(suffix)\(dotExt)"
      }
    }
  }
  let nameBudget = maxNameBytes - suffix.utf8.count
  return "\(truncateUTF8(name, maxBytes: nameBudget))\(suffix)"
}

/// Prefix of `string` whose UTF-8 encoding fits within `maxBytes` bytes, preserving grapheme
/// clusters when possible and falling back to Unicode scalar boundaries.
private func truncateUTF8(_ string: String, maxBytes: Int) -> String {
  guard maxBytes > 0 else { return "" }
  guard string.utf8.count > maxBytes else { return string }
  var used = 0
  var end = string.startIndex
  for index in string.indices {
    let next = string.index(after: index)
    let width = string.utf8.distance(from: index, to: next)
    if used + width > maxBytes { break }
    used += width
    end = next
  }
  if end > string.startIndex { return String(string[..<end]) }
  used = 0
  var scalarEnd = string.unicodeScalars.startIndex
  for index in string.unicodeScalars.indices {
    let next = string.unicodeScalars.index(after: index)
    let width = string.utf8.distance(from: index, to: next)
    if used + width > maxBytes { break }
    used += width
    scalarEnd = next
  }
  return String(string.unicodeScalars[..<scalarEnd])
}

/// Moves `part` into `folder` under the first free name from `name` on. Never replaces a file:
/// `renamex_np(RENAME_EXCL)` fails with EEXIST instead, atomically, so a file another app makes
/// meanwhile is safe too.
func placeWithoutOverwrite(part: URL, folder: URL, name: String) throws -> URL {
  for attempt in 0...maxCollisionSuffix {
    let target = folder.appendingPathComponent(candidateName(name, attempt: attempt))
    if renamex_np(part.path, target.path, UInt32(RENAME_EXCL)) == 0 { return target }
    guard errno == EEXIST else {
      throw TransferFailure(.internal, "Saving the received file failed (\(String(cString: strerror(errno)))).")
    }
  }
  throw TransferFailure(.internal, "Every name from \"\(name)\" to \"\(candidateName(name, attempt: maxCollisionSuffix))\" is taken. Rename some files in AuthDeck's folder and try again.")
}
