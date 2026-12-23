import Foundation

/// How a file of `size` bytes is cut into chunks of `chunkSize` (the last one may be shorter).
/// A zero-byte file has no chunks.
struct ChunkLayout: Equatable {
  let size: Int64
  let chunkSize: Int

  var count: Int { Int((size + Int64(chunkSize) - 1) / Int64(chunkSize)) }

  func offset(of index: Int) -> Int64 { Int64(index) * Int64(chunkSize) }

  func length(of index: Int) -> Int { Int(min(Int64(chunkSize), size - offset(of: index))) }

  /// The `Range` header value that asks the agent for exactly one chunk.
  func rangeHeader(for index: Int) -> String {
    let start = offset(of: index)
    return "bytes=\(start)-\(start + Int64(length(of: index)) - 1)"
  }

  /// Bytes held by the given done chunks.
  func bytes(in indices: some Sequence<Int>) -> Int64 {
    indices.reduce(0) { $0 + Int64(length(of: $1)) }
  }

  /// Indices not in `done`, in order.
  func pending(excluding done: Set<Int>) -> [Int] { (0..<count).filter { !done.contains($0) } }
}
