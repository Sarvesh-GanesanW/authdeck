import XCTest
@testable import AuthdeckTransferEngine

final class ChunkLayoutTests: XCTestCase {
  private let mib = 1024 * 1024

  func testAnEmptyFileHasNoChunks() {
    XCTAssertEqual(ChunkLayout(size: 0, chunkSize: 16 * mib).count, 0)
  }

  func testAnExactMultipleHasFullChunksOnly() {
    let layout = ChunkLayout(size: Int64(48 * mib), chunkSize: 16 * mib)
    XCTAssertEqual(layout.count, 3)
    XCTAssertEqual(layout.length(of: 2), 16 * mib)
  }

  func testTheLastChunkHoldsTheRemainder() {
    let layout = ChunkLayout(size: Int64(300 * mib + 5), chunkSize: 16 * mib)
    XCTAssertEqual(layout.count, 19)
    XCTAssertEqual(layout.length(of: 18), 300 * mib + 5 - 18 * 16 * mib)
    XCTAssertEqual(layout.offset(of: 18), Int64(18 * 16 * mib))
  }

  func testFilesOver4GiBUse64BitOffsets() {
    let layout = ChunkLayout(size: 5 * 1024 * Int64(mib), chunkSize: 16 * mib)
    XCTAssertEqual(layout.count, 320)
    XCTAssertEqual(layout.offset(of: 319), 319 * 16 * Int64(mib))
  }

  func testRangeHeaderAsksForExactlyOneChunk() {
    let layout = ChunkLayout(size: 40, chunkSize: 16)
    XCTAssertEqual(layout.rangeHeader(for: 0), "bytes=0-15")
    XCTAssertEqual(layout.rangeHeader(for: 2), "bytes=32-39")
  }

  func testPendingListsChunksNotDoneInOrder() {
    let layout = ChunkLayout(size: 80, chunkSize: 16)
    XCTAssertEqual(layout.pending(excluding: [0, 3]), [1, 2, 4])
    XCTAssertEqual(layout.bytes(in: [0, 4]), 32)
  }

  func testOutOfRangeAndDuplicateIndicesDoNotOverflowOrDoubleCount() {
    let layout = ChunkLayout(size: Int64(40 * mib), chunkSize: 16 * mib)
    XCTAssertEqual(layout.count, 3)
    XCTAssertEqual(layout.offset(of: -1), 0)
    XCTAssertEqual(layout.offset(of: Int.min), 0)
    XCTAssertEqual(layout.offset(of: 3), 0)
    XCTAssertEqual(layout.offset(of: Int.max), 0)
    XCTAssertEqual(layout.length(of: -5), 0)
    XCTAssertEqual(layout.length(of: 999_999_999_999), 0)
    XCTAssertEqual(layout.bytes(in: [-1, 0, 0, 2, 2, 3, Int.max, Int.min]), Int64(24 * mib))
  }

  func testOneTiBLayoutComputesWithoutOverflow() {
    let oneTiB: Int64 = 1 << 40
    let layout = ChunkLayout(size: oneTiB, chunkSize: 16 * mib)
    XCTAssertEqual(layout.count, 65_536)
    XCTAssertEqual(layout.offset(of: 65_535), oneTiB - Int64(16 * mib))
    XCTAssertEqual(layout.length(of: 65_535), 16 * mib)
  }
}
