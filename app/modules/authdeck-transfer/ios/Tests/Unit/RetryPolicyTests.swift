import XCTest
@testable import AuthdeckTransferEngine

final class RetryPolicyTests: XCTestCase {
  func testBackoffStartsAt250MsAndDoublesTo4Seconds() {
    let policy = RetryPolicy()
    let delays = (1...9).map(policy.delay(after:))
    XCTAssertEqual(delays, [0.25, 0.5, 1, 2, 4, 4, 4, 4, 4])
    XCTAssertEqual(policy.maxAttempts, 10)
  }

  private func refusal(_ status: Int, _ code: String, chunks: [Int]? = nil) -> AgentRefusal {
    var body: [String: Any] = ["error": code, "message": "m"]
    if let chunks { body["chunks"] = chunks }
    return AgentRefusal(status: status, code: code, body: body)
  }

  func testRefusalsFollowTheProtocolTable() {
    XCTAssertEqual(action(for: refusal(401, "token_expired")), .renewToken)
    XCTAssertEqual(action(for: refusal(401, "token_used")), .renewToken)
    XCTAssertEqual(action(for: refusal(403, "device_mismatch")), .fail(.notAllowed))
    XCTAssertEqual(action(for: refusal(404, "transfer_unknown")), .fail(.transferUnknown))
    XCTAssertEqual(action(for: refusal(409, "chunk_busy")), .retry)
    XCTAssertEqual(action(for: refusal(409, "chunks_missing", chunks: [2, 5])), .resend([2, 5]))
    XCTAssertEqual(action(for: refusal(409, "chunk_mismatch", chunks: [1])), .resend([1]))
    XCTAssertEqual(action(for: refusal(409, "source_changed")), .fail(.sourceChanged))
    XCTAssertEqual(action(for: refusal(507, "insufficient_space")), .fail(.insufficientSpace))
    XCTAssertEqual(action(for: refusal(507, "disk_full")), .fail(.diskFull))
    XCTAssertEqual(action(for: refusal(500, "internal")), .retry)
    XCTAssertEqual(action(for: refusal(503, "http_503")), .retry)
  }

  func testClientBugsStopInsteadOfRetrying() {
    for (status, code) in [(400, "wrong_length"), (400, "bad_manifest"), (405, "wrong_direction"), (411, "length_required"), (416, "range_not_chunk")] {
      XCTAssertEqual(action(for: refusal(status, code)), .fail(.internal), "\(status) \(code)")
    }
  }

  func testUrlErrorsThatMeanNoRouteCountAsUnreachable() {
    XCTAssertTrue(networkFailure(URLError(.cannotConnectToHost)).isConnectivity)
    XCTAssertTrue(networkFailure(URLError(.timedOut)).isConnectivity)
    XCTAssertFalse(networkFailure(URLError(.networkConnectionLost)).isConnectivity)
  }
}
