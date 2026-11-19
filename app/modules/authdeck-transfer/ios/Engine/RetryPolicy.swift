import Foundation

/// Backoff for one request: 250 ms doubling to 4 s, 10 attempts (docs/file-transfer.md, Errors).
struct RetryPolicy: Equatable {
  var firstDelay: TimeInterval = 0.25
  var maxDelay: TimeInterval = 4
  var maxAttempts = 10

  /// The wait after failed attempt number `attempt` (1-based).
  func delay(after attempt: Int) -> TimeInterval {
    let doublings = Double(max(0, attempt - 1))
    return min(firstDelay * pow(2, doublings), maxDelay)
  }
}

/// What to do with an agent's refusal, per the protocol's error table.
enum RefusalAction: Equatable {
  /// Back off and send the same request again (5xx, `chunk_busy`).
  case retry
  /// 503 `too_many_connections`: the agent is at its connection limit for this device. Back off
  /// and send again without spending an attempt: the phone's connection count is set by
  /// JavaScript and the agent's limit can change, so being over it is not this request failing.
  case waitForConnection
  /// The token was refused: get a fresh one, then send again.
  case renewToken
  /// `chunks_missing` / `chunk_mismatch` from finish: send those chunks again.
  case resend([Int])
  /// Stop the transfer with this code.
  case fail(TransferErrorCode)
}

func action(for refusal: AgentRefusal) -> RefusalAction {
  switch (refusal.status, refusal.code) {
  case (401, _): return .renewToken
  case (403, _): return .fail(.notAllowed)
  case (404, "transfer_unknown"): return .fail(.transferUnknown)
  case (409, "chunk_busy"): return .retry
  case (409, "chunks_missing"), (409, "chunk_mismatch"): return .resend(refusal.chunkIndices)
  case (409, "source_changed"): return .fail(.sourceChanged)
  // The agent found its half-received file replaced and ended the transfer: it no longer has it.
  case (409, "part_replaced"): return .fail(.transferUnknown)
  case (507, "insufficient_space"): return .fail(.insufficientSpace)
  case (507, "disk_full"): return .fail(.diskFull)
  case (503, "too_many_connections"): return .waitForConnection
  case (500..., _): return .retry
  // The agent never redirects; one is unexpected, like the 4xx below, and is not followed.
  case (300..<400, _): return .fail(.internal)
  // 400, 405, 411, 416 and anything else: the request itself is wrong, so a retry can't help.
  default: return .fail(.internal)
  }
}

/// The message the person sees when a refusal ends the transfer.
func failureMessage(for refusal: AgentRefusal, code: TransferErrorCode) -> String {
  switch code {
  case .notAllowed: return "This transfer belongs to another device. Start it again from this phone."
  case .transferUnknown: return "The computer no longer knows this transfer (cancelled or finished elsewhere). Start it again."
  case .sourceChanged: return "The file changed or moved on the computer during the transfer. Start it again."
  case .insufficientSpace:
    return "The computer does not have room for this file. Free some space there and send it again."
  case .diskFull: return "The computer ran out of space while saving the file. Free some space there and send it again."
  default: return "The computer refused the request (\(refusal.status) \(refusal.code)). Update AuthDeck on both devices and try again."
  }
}
