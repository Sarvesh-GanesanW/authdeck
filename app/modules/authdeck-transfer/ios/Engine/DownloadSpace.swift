import Foundation

/// Room kept free on the phone beyond every open download's remaining bytes, like the agent's reserve.
let downloadSpaceReserve: Int64 = 256 * 1024 * 1024

extension StoredTransfer {
  /// Bytes this transfer still has to write to the phone.
  var remainingBytes: Int64 { max(0, size - bytesDone) }

  /// A download that is running, paused or waiting for a token: its remaining bytes are spoken for.
  var isOpenDownload: Bool { direction == .download && !state.isFinal }
}

/// Fails with `insufficient_space` unless `free` covers `candidate`'s remaining bytes, those of
/// every other open download in `transfers`, and the reserve. A download's `.part` is sparse after
/// `ftruncate`, so free space alone does not show what open downloads will still write. With
/// `free` unknown, the write itself reports a full disk (`disk_full`).
func checkDownloadSpace(for candidate: StoredTransfer, among transfers: [StoredTransfer], free: Int64?) throws {
  guard let free else { return }
  let others = transfers.filter { $0.isOpenDownload && $0.transferId != candidate.transferId }.reduce(Int64(0)) { $0 + $1.remainingBytes }
  let needed = candidate.remainingBytes + others + downloadSpaceReserve
  guard free < needed else { return }
  let formatter = ByteCountFormatter()
  let othersNote = others > 0 ? ", counting \(formatter.string(fromByteCount: others)) other downloads still need," : ""
  throw TransferFailure(.insufficientSpace, "The phone needs \(formatter.string(fromByteCount: needed)) free for this file\(othersNote) and has \(formatter.string(fromByteCount: free)). Free some space, or finish or cancel other downloads, and try again.")
}
