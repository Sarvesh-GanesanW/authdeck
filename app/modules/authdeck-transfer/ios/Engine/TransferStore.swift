import Foundation

enum TransferDirection: String, Codable {
  case upload
  case download
}

/// `TransferState` in index.ts.
enum TransferState: String, Codable {
  case running
  case paused
  case waitingToken = "waiting-token"
  case failed
  case done
  case cancelled

  var isFinal: Bool { self == .failed || self == .done || self == .cancelled }
}

/// Everything native keeps about one transfer between runs of the app. Never holds the token:
/// after a restart the app asks the agent for a fresh one (`waiting-token`).
struct StoredTransfer: Codable, Equatable {
  var transferId: String
  var direction: TransferDirection
  var name: String
  var size: Int64
  var chunkSize: Int
  var connections: Int
  var host: String
  var port: Int
  var spkiSha256: String
  var state: TransferState
  var pausedReason: StopReason?
  /// Ms since the epoch.
  var updatedAt: Int64
  /// Our SHA-256 (hex) of each chunk this phone has fully sent (upload) or written (download).
  var chunkSha256: [Int: String] = [:]
  /// Upload: the file being sent, and its size and modification time when the transfer started,
  /// so a resume can tell that it changed.
  var sourcePath: String?
  var sourceModifiedAt: Double?
  /// Upload: a bookmark to the file (see `sourceBookmark(for:)`), so a resume after a restart can
  /// still read a file picked in the Files app.
  var sourceBookmark: Data?
  /// Download: where it was saved, once done.
  var savedPath: String?
  var error: TransferErrorCode?
  var errorMessage: String?

  var layout: ChunkLayout { ChunkLayout(size: size, chunkSize: chunkSize) }

  /// Bytes in chunks this phone knows are done.
  var bytesDone: Int64 { layout.bytes(in: chunkSha256.keys) }

  /// The `TransferRecord` shape of index.ts.
  var jsRecord: [String: Any] {
    var record: [String: Any] = [
      "transferId": transferId, "direction": direction.rawValue, "name": name, "size": size,
      "bytesDone": state == .done ? size : bytesDone, "state": state.rawValue, "host": host, "port": port,
      "updatedAt": updatedAt,
    ]
    if let savedPath { record["savedUri"] = URL(fileURLWithPath: savedPath).absoluteString }
    if let error { record["error"] = error.rawValue }
    return record
  }
}

func nowMillis() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }

/// One JSON file per transfer in a folder under Application Support, written atomically, so the
/// list and every chunk's progress survive the app being killed.
final class TransferStore {
  let folder: URL
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  init(folder: URL) throws {
    self.folder = folder
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    var folderURL = folder
    try folderURL.setResourceValues(values)
  }

  /// The standard place: Application Support/AuthDeckTransfers.
  static func standardFolder() throws -> URL {
    let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    return support.appendingPathComponent("AuthDeckTransfers", isDirectory: true)
  }

  func recordFile(_ transferId: String) -> URL { folder.appendingPathComponent("\(transferId).json") }

  /// Where a download's bytes land until it is done.
  func partFile(_ transferId: String) -> URL { folder.appendingPathComponent("\(transferId).part") }

  func save(_ transfer: StoredTransfer) throws {
    try encoder.encode(transfer).write(to: recordFile(transfer.transferId), options: [.atomic])
  }

  /// Every readable record. A file that does not decode (a crash mid-write can't cause that: writes
  /// are atomic) is skipped rather than blocking the rest.
  func loadAll() -> [StoredTransfer] {
    let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    return files.filter { $0.pathExtension == "json" }.compactMap { file in
      (try? Data(contentsOf: file)).flatMap { try? decoder.decode(StoredTransfer.self, from: $0) }
    }
  }

  /// Deletes the record and any partial download.
  func remove(_ transferId: String) {
    try? FileManager.default.removeItem(at: recordFile(transferId))
    try? FileManager.default.removeItem(at: partFile(transferId))
  }
}
