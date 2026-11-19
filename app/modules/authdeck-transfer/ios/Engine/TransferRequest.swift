import Foundation

private let minChunkSize = 1024 * 1024
private let maxChunkSize = 64 * 1024 * 1024
private let connectionRange = 1...8
private let portRange = 1...65535
/// JS numbers are exact up to 2^53.
private let maxSafeInteger: Double = 9_007_199_254_740_991

/// `UploadStart` / `DownloadStart` from index.ts, as JS sent them (numbers are doubles).
struct TransferRequest {
  var transferId: String
  var token: String
  var host: String
  var port: Double
  var spkiSha256: String
  var chunkSize: Double
  var connections: Double
  var name: String
  var size: Double
  /// Upload only: a `file://` URL.
  var sourceUri: String?
}

/// A request that passed `validated()`: whole numbers in range, a plain name, a hex pin.
struct ValidTransferRequest {
  let transferId: String
  let token: String
  let host: String
  let port: Int
  let pin: SpkiPin
  let chunkSize: Int
  let connections: Int
  let name: String
  let size: Int64
  let sourceURL: URL?
}

func isTransferId(_ id: String) -> Bool {
  id.utf8.count == 32 && id.utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
}

/// Throws `bad_input` naming the first field that is wrong.
func validTransferId(_ id: String) throws -> String {
  guard isTransferId(id) else { throw badInput("transferId must be 32 lowercase hex characters") }
  return id
}

/// A token is opaque, but it goes into a header: no whitespace or control characters.
func validToken(_ token: String) throws -> String {
  let isHeaderSafe = token.unicodeScalars.allSatisfy { $0.value > 0x20 && $0.value < 0x7F }
  guard !token.isEmpty, isHeaderSafe else { throw badInput("token is empty or has characters a header can't carry") }
  return token
}

extension TransferRequest {
  func validated(isUpload: Bool) throws -> ValidTransferRequest {
    let id = try validTransferId(transferId)
    let token = try validToken(token)
    guard !host.trimmingCharacters(in: .whitespaces).isEmpty, !host.contains("/") else { throw badInput("host is empty or not an address") }
    guard let pin = SpkiPin(hex: spkiSha256) else { throw badInput("spkiSha256 must be 64 lowercase hex characters") }
    let port = try wholeNumber(port, "port", in: Double(portRange.lowerBound)...Double(portRange.upperBound))
    let chunkSize = try wholeNumber(chunkSize, "chunkSize", in: Double(minChunkSize)...Double(maxChunkSize))
    let connections = try wholeNumber(connections, "connections", in: Double(connectionRange.lowerBound)...Double(connectionRange.upperBound))
    let size = try wholeNumber(size, "size", in: 0...maxSafeInteger)
    guard isPlainFileName(name) else { throw badInput("name must be one plain file name") }
    var sourceURL: URL?
    if isUpload {
      guard let uri = sourceUri, let url = URL(string: uri), url.isFileURL else { throw badInput("sourceUri must be a file:// URL") }
      sourceURL = url
    }
    return ValidTransferRequest(transferId: id, token: token, host: host, port: Int(port), pin: pin, chunkSize: Int(chunkSize),
                                connections: Int(connections), name: name, size: Int64(size), sourceURL: sourceURL)
  }
}

private func wholeNumber(_ value: Double, _ field: String, in range: ClosedRange<Double>) throws -> Double {
  guard value.rounded() == value, range.contains(value) else {
    throw badInput("\(field) must be a whole number from \(Int64(range.lowerBound)) to \(Int64(range.upperBound))")
  }
  return value
}

private func badInput(_ detail: String) -> TransferFailure { TransferFailure(.badInput, "Invalid transfer request: \(detail).") }
