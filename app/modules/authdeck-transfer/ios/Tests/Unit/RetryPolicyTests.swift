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
    XCTAssertEqual(action(for: refusal(409, "part_replaced")), .fail(.transferUnknown))
    XCTAssertEqual(action(for: refusal(507, "insufficient_space")), .fail(.insufficientSpace))
    XCTAssertEqual(action(for: refusal(507, "disk_full")), .fail(.diskFull))
    XCTAssertEqual(action(for: refusal(500, "internal")), .retry)
    XCTAssertEqual(action(for: refusal(503, "http_503")), .retry)
    XCTAssertEqual(action(for: refusal(503, "too_many_connections")), .waitForConnection)
    XCTAssertEqual(action(for: refusal(500, "too_many_connections")), .retry)
  }

  /// A session nothing is sent through: `withRetries` runs the closures it is given.
  private func session(control: JobControl = JobControl(token: "ft1_x") {}, isNetworkAvailable: @escaping () -> Bool = { true }) throws -> AgentSession {
    let endpoint = AgentEndpoint(host: "127.0.0.1", port: 47789, pin: try XCTUnwrap(SpkiPin(hex: String(repeating: "ab", count: 32))),
                                 transferId: String(repeating: "a", count: 32), connections: 1)
    return AgentSession(endpoint: endpoint, control: control, policy: RetryPolicy(firstDelay: 0.001, maxDelay: 0.004),
                        isNetworkAvailable: isNetworkAvailable)
  }

  func testTooManyConnectionsWaitsWithoutSpendingAttempts() throws {
    let agent = try session()
    defer { agent.close() }
    var calls = 0
    var retries = 0
    let reply = try agent.withRetries(onRetry: { retries += 1 }) { _ -> String in
      calls += 1
      if calls <= 20 { throw refusal(503, "too_many_connections") }
      return "ok"
    }
    XCTAssertEqual(reply, "ok")
    XCTAssertEqual(calls, 21)
    XCTAssertEqual(retries, 20, "each wait restarts the chunk's progress")
  }

  func testOrdinary503sStillRunOutOfAttempts() throws {
    let agent = try session()
    defer { agent.close() }
    var calls = 0
    XCTAssertThrowsError(try agent.withRetries { _ -> String in
      calls += 1
      throw refusal(503, "http_503")
    }) { XCTAssertEqual(($0 as? TransferFailure)?.code, .tooManyRetries) }
    XCTAssertEqual(calls, 10)
  }

  func testAWaitForAConnectionEndsOnAPause() throws {
    let control = JobControl(token: "ft1_x") {}
    let agent = try session(control: control)
    defer { agent.close() }
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { control.stop(.person) }
    XCTAssertThrowsError(try agent.withRetries { _ -> String in throw refusal(503, "too_many_connections") }) {
      XCTAssertEqual(($0 as? JobStopped)?.reason, .person)
    }
  }

  func testAWaitForAConnectionEndsWhenTheNetworkIsGone() throws {
    let agent = try session(isNetworkAvailable: { false })
    defer { agent.close() }
    var calls = 0
    XCTAssertThrowsError(try agent.withRetries { _ -> String in
      calls += 1
      throw refusal(503, "too_many_connections")
    }) { XCTAssertEqual(($0 as? JobStopped)?.reason, .network) }
    XCTAssertEqual(calls, 1)
  }

  func testClientBugsStopInsteadOfRetrying() {
    for (status, code) in [(400, "wrong_length"), (400, "bad_manifest"), (405, "wrong_direction"), (411, "length_required"), (416, "range_not_chunk")] {
      XCTAssertEqual(action(for: refusal(status, code)), .fail(.internal), "\(status) \(code)")
    }
  }

  func testARedirectIsUnexpectedAndStops() {
    for status in [301, 302, 303, 307, 308] {
      XCTAssertEqual(action(for: refusal(status, "http_\(status)")), .fail(.internal), "\(status)")
    }
  }

  func testAnOversizedErrorBodyFailsByItsStatus() {
    XCTAssertEqual(action(for: AgentRefusal(status: 400, code: replyTooLarge, body: [:])), .fail(.internal))
    XCTAssertEqual(action(for: AgentRefusal(status: 503, code: replyTooLarge, body: [:])), .retry)
  }

  func testTheSessionRefusesEveryRedirect() throws {
    let endpoint = AgentEndpoint(host: "127.0.0.1", port: 47789, pin: try XCTUnwrap(SpkiPin(hex: String(repeating: "ab", count: 32))),
                                 transferId: String(repeating: "a", count: 32), connections: 1)
    let agent = AgentSession(endpoint: endpoint, control: JobControl(token: "ft1_x") {}, policy: RetryPolicy(), isNetworkAvailable: { true })
    defer { agent.close() }
    let original = URLRequest(url: URL(string: endpoint.transferURL)!)
    let redirect = try XCTUnwrap(HTTPURLResponse(url: original.url!, statusCode: 302, httpVersion: "HTTP/1.1",
                                                 headerFields: ["Location": "https://198.51.100.7/steal"]))
    let task = URLSession.shared.dataTask(with: original)
    var followed: URLRequest?? = .none
    agent.urlSession(URLSession.shared, task: task, willPerformHTTPRedirection: redirect,
                     newRequest: URLRequest(url: URL(string: "https://198.51.100.7/steal")!)) { followed = .some($0) }
    XCTAssertEqual(followed, .some(nil), "the redirect was followed")
  }

  func testUrlErrorsThatMeanNoRouteCountAsUnreachable() {
    XCTAssertTrue(networkFailure(URLError(.cannotConnectToHost)).isConnectivity)
    XCTAssertTrue(networkFailure(URLError(.timedOut)).isConnectivity)
    XCTAssertFalse(networkFailure(URLError(.networkConnectionLost)).isConnectivity)
  }

  func testOversized2xxReplyFailsWithoutRetrying() {
    XCTAssertEqual(action(for: AgentRefusal(status: 200, code: replyTooLarge, body: [:])), .fail(.internal))
  }

  func testDoneChunksAndRefusalChunkIndicesIgnoreBooleansAndFractions() {
    let status: [String: Any] = [
      "chunks": [
        ["index": 0, "sha256": "aa"],
        ["index": true, "sha256": "bb"],
        ["index": 1.5, "sha256": "cc"],
        ["index": 2, "sha256": "dd"],
      ],
    ]
    XCTAssertEqual(doneChunks(inStatus: status), [0: "aa", 2: "dd"])

    let refusal = AgentRefusal(status: 409, code: "chunks_missing", body: ["chunks": [0, true, 1.5, 3, "x"]])
    XCTAssertEqual(refusal.chunkIndices, [0, 3])
  }

  func testRequestWithMalformedHostThrowsBadInputInsteadOfCrashing() throws {
    let endpoint = AgentEndpoint(host: "bad host", port: 47789, pin: try XCTUnwrap(SpkiPin(hex: String(repeating: "ab", count: 32))),
                                 transferId: String(repeating: "a", count: 32), connections: 1)
    let agent = AgentSession(endpoint: endpoint, control: JobControl(token: "ft1_x") {}, policy: RetryPolicy(), isNetworkAvailable: { true })
    defer { agent.close() }
    XCTAssertThrowsError(try agent.request("", method: "GET", token: "ft1_x")) {
      XCTAssertEqual(($0 as? TransferFailure)?.code, .badInput)
    }
  }

  func testPerformAfterCancelAllRejectsImmediately() throws {
    let agent = try session()
    defer { agent.close() }
    agent.cancelAll()
    let started = Date()
    XCTAssertThrowsError(try agent.perform(try agent.request("", method: "GET", token: "ft1_x")))
    XCTAssertLessThan(Date().timeIntervalSince(started), 1)
  }
}
