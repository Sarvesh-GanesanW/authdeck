import Foundation

/// The error codes of the JS contract (`TransferErrorCode` in index.ts). Every rejection and every
/// `onFailed` carries one of these.
enum TransferErrorCode: String, Codable {
  case badInput = "bad_input"
  case sourceUnreadable = "source_unreadable"
  case pinMismatch = "pin_mismatch"
  case unreachable
  case insufficientSpace = "insufficient_space"
  case diskFull = "disk_full"
  case transferUnknown = "transfer_unknown"
  case sourceChanged = "source_changed"
  case chunkMismatch = "chunk_mismatch"
  case tooManyRetries = "too_many_retries"
  case notAllowed = "not_allowed"
  case unknownTransfer = "unknown_transfer"
  case `internal`
}

/// A transfer ends with this: it is not retried. The message is shown to the person, so it says
/// what happened and what to do; it never carries a token, a path or file content.
struct TransferFailure: Error, CustomStringConvertible {
  let code: TransferErrorCode
  let message: String

  init(_ code: TransferErrorCode, _ message: String) {
    self.code = code
    self.message = message
  }

  var description: String { "\(code.rawValue): \(message)" }
}

/// The agent answered with a non-2xx status. `body` is its JSON error (`{ error, message, ... }`).
struct AgentRefusal: Error, CustomStringConvertible {
  let status: Int
  let code: String
  let body: [String: Any]

  var description: String { "the agent refused (\(status) \(code))" }

  /// Chunk indices the agent listed with a 409 (`chunks_missing`, `chunk_mismatch`).
  var chunkIndices: [Int] { (body["chunks"] as? [Any] ?? []).compactMap(jsonExactInt) }
}

/// Extracts an exact integer from a JSON value, rejecting booleans, fractions, and overflowing numbers.
func jsonExactInt(_ value: Any?) -> Int? {
  guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
  if !CFNumberIsFloatType(number) {
    return Int(exactly: number.int64Value)
  }
  let double = number.doubleValue
  guard double.isFinite, double.rounded() == double,
        double >= -9_007_199_254_740_992, double <= 9_007_199_254_740_992 else { return nil }
  return Int(double)
}

/// The request never got an HTTP answer: no route, dropped connection, timeout, short body.
struct NetworkFailure: Error, CustomStringConvertible {
  let description: String
  /// True when the agent could not be reached at all (as opposed to a connection that broke).
  let isConnectivity: Bool

  init(_ description: String, isConnectivity: Bool = false) {
    self.description = description
    self.isConnectivity = isConnectivity
  }
}

/// Why a job stopped before it ended: a pause (person, network, background time) or a cancel.
enum StopReason: String, Codable {
  case person
  case network
  case backgroundLimit = "background-limit"
  case cancel
}

/// Thrown out of a job's loops once it has been told to stop; never surfaces as a failure.
struct JobStopped: Error {
  let reason: StopReason
}
