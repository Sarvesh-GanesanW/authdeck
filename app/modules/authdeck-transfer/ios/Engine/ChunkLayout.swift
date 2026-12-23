import Foundation

/// How a file of `size` bytes is cut into chunks of `chunkSize` (the last one may be shorter).
/// A zero-byte file has no chunks.
struct ChunkLayout: Equatable {
  let size: Int64
  let chunkSize: Int

  var count: Int {
    guard size > 0, chunkSize > 0 else { return 0 }
    return Int((size - 1) / Int64(chunkSize) + 1)
  }

  func contains(_ index: Int) -> Bool { index >= 0 && index < count }

  func offset(of index: Int) -> Int64 {
    guard contains(index) else { return 0 }
    let (product, overflow) = Int64(index).multipliedReportingOverflow(by: Int64(chunkSize))
    return overflow ? size : product
  }

  func length(of index: Int) -> Int {
    guard contains(index) else { return 0 }
    return Int(min(Int64(chunkSize), size - offset(of: index)))
  }

  /// The `Range` header value that asks the agent for exactly one chunk.
  func rangeHeader(for index: Int) -> String {
    let start = offset(of: index)
    return "bytes=\(start)-\(start + Int64(length(of: index)) - 1)"
  }

  /// Bytes held by the given done chunks (ignoring out-of-range and duplicate indices).
  func bytes(in indices: some Sequence<Int>) -> Int64 {
    var seen = Set<Int>()
    var total: Int64 = 0
    for index in indices where contains(index) && seen.insert(index).inserted {
      total += Int64(length(of: index))
    }
    return total
  }

  /// Indices not in `done`, in order.
  func pending(excluding done: Set<Int>) -> [Int] { (0..<count).filter { !done.contains($0) } }
}
