import Foundation

private let maxCollisionSuffix = 9999
private let maxNameBytes = 255

/// True for one plain file name: not empty, no separator or NUL, not `.` or `..`, at most 255
/// bytes. The agent sanitizes names already; this keeps a bad one from leaving Documents.
func isPlainFileName(_ name: String) -> Bool {
  guard !name.isEmpty, name != ".", name != "..", name.utf8.count <= maxNameBytes else { return false }
  return !name.contains("/") && !name.contains("\0")
}

/// "name.ext" for attempt 0, then "name (1).ext", "name (2).ext", ...
func candidateName(_ name: String, attempt: Int) -> String {
  guard attempt > 0 else { return name }
  let ext = (name as NSString).pathExtension
  // ".profile" has no stem to keep apart from its extension: number the whole name.
  let hasStem = !ext.isEmpty && name.count > ext.count + 1
  guard hasStem else { return "\(name) (\(attempt))" }
  let stem = String(name.dropLast(ext.count + 1))
  return "\(stem) (\(attempt)).\(ext)"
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
