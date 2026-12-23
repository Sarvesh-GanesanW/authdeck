import Foundation

/// The App Group the main app and its (future) share extension both belong to.
let sharedAppGroup = "group.dev.authdeck.app"
/// Posted (Darwin notification) by the share extension after it finishes a batch.
let sharedItemsNotification = "dev.authdeck.app.shared"

private let inboxFolderName = "ShareInbox"
private let manifestName = "manifest.json"
/// A batch with no manifest this long is one the extension never finished: it is dropped.
private let abandonedBatchAge: TimeInterval = 24 * 60 * 60

/// `SharedItem` from index.ts.
struct SharedItem: Equatable {
  let url: URL
  let name: String
  let size: Int64
  let mimeType: String?

  var jsObject: [String: Any] {
    ["uri": url.absoluteString, "name": name, "size": size, "mimeType": mimeType as Any]
  }
}

/// Reads what the share extension leaves in the App Group container.
///
/// The extension's side of the contract: for each share, make
/// `<group>/ShareInbox/<batch id>/`, copy the files into it, then write `manifest.json` last
/// (atomically) as `{ "items": [{ "file": "<file name in the folder>", "name": "<display name>",
/// "mimeType": "<type or null>" }] }`, and post the Darwin notification `dev.authdeck.app.shared`.
/// A folder without a manifest is still being written and is left alone.
///
/// Taking a batch moves its folder into the app's own container (`AuthDeckShared/`), so the files
/// outlive the group container's clean-up and stay readable for the upload.
final class SharedInbox {
  private let inbox: URL?
  private let destination: URL
  private let fileManager = FileManager.default

  /// `inbox` is nil when the app has no App Group entitlement: then nothing is ever shared in.
  init(inbox: URL?, destination: URL) {
    self.inbox = inbox
    self.destination = destination
  }

  static func standard() throws -> SharedInbox {
    let group = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: sharedAppGroup)
    return SharedInbox(inbox: group?.appendingPathComponent(inboxFolderName, isDirectory: true), destination: try standardDestination())
  }

  /// Application Support/AuthDeckShared: where taken batches live until their uploads end.
  static func standardDestination() throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    return support.appendingPathComponent("AuthDeckShared", isDirectory: true)
  }

  /// Every finished batch, oldest first, moved out of the inbox. Items whose file is missing or
  /// whose name would leave the batch folder are skipped.
  func take() throws -> [SharedItem] {
    guard let inbox, fileManager.fileExists(atPath: inbox.path) else { return [] }
    try fileManager.createDirectory(at: destination, withIntermediateDirectories: true)
    let batches = try fileManager.contentsOfDirectory(at: inbox, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles])
      .sorted { creationDate($0) < creationDate($1) }
    var items: [SharedItem] = []
    for batch in batches {
      let manifest = batch.appendingPathComponent(manifestName)
      guard fileManager.fileExists(atPath: manifest.path) else {
        if Date().timeIntervalSince(creationDate(batch)) > abandonedBatchAge { try? fileManager.removeItem(at: batch) }
        continue
      }
      items += try takeBatch(batch, manifest: manifest)
    }
    return items
  }

  private func takeBatch(_ batch: URL, manifest: URL) throws -> [SharedItem] {
    let entries = parseManifest(try Data(contentsOf: manifest))
    let moved = destination.appendingPathComponent(batch.lastPathComponent, isDirectory: true)
    try? fileManager.removeItem(at: moved)
    try fileManager.moveItem(at: batch, to: moved)
    try? fileManager.removeItem(at: moved.appendingPathComponent(manifestName))
    return entries.compactMap { entry in
      guard isPlainFileName(entry.file), entry.file != manifestName else { return nil }
      let file = moved.appendingPathComponent(entry.file)
      guard let size = (try? fileManager.attributesOfItem(atPath: file.path))?[.size] as? NSNumber else { return nil }
      let name = isPlainFileName(entry.name) ? entry.name : entry.file
      return SharedItem(url: file, name: name, size: size.int64Value, mimeType: entry.mimeType)
    }
  }

  private func creationDate(_ url: URL) -> Date {
    (try? url.resourceValues(forKeys: [.creationDateKey]))?.creationDate ?? .distantPast
  }
}

struct ManifestEntry: Equatable {
  let file: String
  let name: String
  let mimeType: String?
}

/// The manifest's items; anything malformed is skipped. It comes from another process, so it is
/// treated as untrusted data.
func parseManifest(_ data: Data) -> [ManifestEntry] {
  let items = jsonObject(data)["items"] as? [[String: Any]] ?? []
  return items.compactMap { item in
    guard let file = item["file"] as? String else { return nil }
    return ManifestEntry(file: file, name: item["name"] as? String ?? file, mimeType: item["mimeType"] as? String)
  }
}
