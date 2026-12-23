import Darwin
import Foundation

private let minChunkSize = 1024 * 1024
private let maxChunkSize = 64 * 1024 * 1024
private let connectionRange = 1...8
private let portRange = 1...65535
/// 1 TiB cap: keeps chunk counts bounded and avoids overflow in layout arithmetic.
private let maxTransferSize: Int64 = 1 << 40
private let sampleTransferId = String(repeating: "0", count: 32)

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

/// Validated `AgentEndpoint` fields (`host`, `port`, `spkiSha256`), shared across start,
/// `provideToken`, and `resume`.
struct ValidEndpoint: Equatable {
  let host: String
  let port: Int
  let pin: SpkiPin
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

/// Normalizes a local-network host: strips outer `[...]` from IPv6 literals, decodes `%25` in
/// IPv6 zone IDs to canonical `%<zone>`, and rejects whitespace, control characters, paths, or
/// malformed literals.
func normalizeHost(_ rawHost: String) throws -> String {
  guard !rawHost.isEmpty else { throw badInput("host is empty or not an address") }
  let isBracketed = rawHost.hasPrefix("[") || rawHost.hasSuffix("]")
  let bare: String
  if isBracketed {
    guard rawHost.hasPrefix("["), rawHost.hasSuffix("]"), rawHost.count > 2 else {
      throw badInput("host has malformed IPv6 brackets")
    }
    bare = String(rawHost.dropFirst().dropLast())
  } else {
    bare = rawHost
  }
  let hasUnsafeScalar = bare.unicodeScalars.contains { scalar in
    scalar.value <= 0x20 || scalar.value >= 0x7F
      || scalar == "/" || scalar == "\\" || scalar == "?" || scalar == "#" || scalar == "@"
      || scalar == "[" || scalar == "]"
  }
  guard !bare.isEmpty, !hasUnsafeScalar else { throw badInput("host is empty or not an address") }

  if bare.contains(":") {
    return try normalizeIPv6Host(bare, wasBracketed: isBracketed)
  }
  guard !isBracketed, !bare.contains("%") else { throw badInput("host is not a valid address") }
  return bare
}

private func normalizeIPv6Host(_ bare: String, wasBracketed: Bool) throws -> String {
  let address: String
  let zone: String?
  if let percent = bare.firstIndex(of: "%") {
    address = String(bare[..<percent])
    let rawZone = String(bare[bare.index(after: percent)...])
    let decodedZone: String
    if rawZone.hasPrefix("25") && rawZone.count > 2 {
      decodedZone = String(rawZone.dropFirst(2))
    } else if wasBracketed && rawZone == "25" {
      throw badInput("host has an empty IPv6 zone id")
    } else {
      decodedZone = rawZone
    }
    guard !decodedZone.isEmpty, decodedZone.unicodeScalars.allSatisfy(isUnreservedZoneScalar) else {
      throw badInput("host has an invalid IPv6 zone id")
    }
    zone = decodedZone
  } else {
    address = bare
    zone = nil
  }
  var parsed = in6_addr()
  guard address.withCString({ inet_pton(AF_INET6, $0, &parsed) }) == 1 else {
    throw badInput("host is not a valid IPv6 address")
  }
  return zone.map { "\(address)%\($0)" } ?? address
}

private func isUnreservedZoneScalar(_ scalar: UnicodeScalar) -> Bool {
  switch scalar.value {
  case 0x30...0x39, 0x41...0x5A, 0x61...0x7A, 0x2D, 0x2E, 0x5F, 0x7E: return true
  default: return false
  }
}

/// Formats a stored/normalized host for an HTTPS authority: strips any legacy outer brackets,
/// RFC 6874 `%25`-encodes IPv6 zone IDs, and wraps IPv6 literals in `[...]`.
func formatHostForURL(_ host: String) -> String {
  let bare: String
  if host.hasPrefix("["), host.hasSuffix("]"), host.count > 2 {
    bare = String(host.dropFirst().dropLast())
  } else {
    bare = host
  }
  guard bare.contains(":") else { return bare }
  if let percent = bare.firstIndex(of: "%") {
    let address = bare[..<percent]
    let zone = bare[bare.index(after: percent)...]
    let encodedZone = zone.hasPrefix("25") && zone.count > 2 ? String(zone) : "25\(zone)"
    return "[\(address)%\(encodedZone)]"
  }
  return "[\(bare)]"
}

/// Builds and validates `https://<host>:<port>/ft/v1/transfers/<id><suffix>`.
func buildTransferURL(host: String, port: Int, transferId: String, suffix: String = "") -> URL? {
  let authority = "\(formatHostForURL(host)):\(port)"
  guard let url = URL(string: "https://\(authority)/ft/v1/transfers/\(transferId)\(suffix)"),
        url.scheme == "https",
        url.host != nil,
        url.port == port,
        url.user == nil,
        url.password == nil,
        url.query == nil,
        url.fragment == nil
  else { return nil }
  return url
}

func validEndpoint(host: String, port: Double, spkiSha256: String, transferId: String = sampleTransferId) throws -> ValidEndpoint {
  let normalizedHost = try normalizeHost(host)
  guard let pin = SpkiPin(hex: spkiSha256) else { throw badInput("spkiSha256 must be 64 lowercase hex characters") }
  let validPort = Int(try wholeNumber(port, "port", in: Double(portRange.lowerBound)...Double(portRange.upperBound)))
  guard buildTransferURL(host: normalizedHost, port: validPort, transferId: transferId) != nil else {
    throw badInput("host and port do not form a valid transfer URL")
  }
  return ValidEndpoint(host: normalizedHost, port: validPort, pin: pin)
}

func validEndpoint(_ raw: [String: Any]) throws -> ValidEndpoint {
  guard let host = raw["host"] as? String else { throw badInput("host must be a string") }
  guard let portNumber = raw["port"] as? NSNumber, CFGetTypeID(portNumber) != CFBooleanGetTypeID() else {
    throw badInput("port must be a number")
  }
  guard let spkiSha256 = raw["spkiSha256"] as? String else { throw badInput("spkiSha256 must be a string") }
  return try validEndpoint(host: host, port: portNumber.doubleValue, spkiSha256: spkiSha256)
}

extension TransferRequest {
  func validated(isUpload: Bool) throws -> ValidTransferRequest {
    let id = try validTransferId(transferId)
    let token = try validToken(token)
    let endpoint = try validEndpoint(host: host, port: port, spkiSha256: spkiSha256, transferId: id)
    let chunkSize = try wholeNumber(chunkSize, "chunkSize", in: Double(minChunkSize)...Double(maxChunkSize))
    let connections = try wholeNumber(connections, "connections", in: Double(connectionRange.lowerBound)...Double(connectionRange.upperBound))
    let size = try wholeNumber(size, "size", in: 0...Double(maxTransferSize))
    guard isPlainFileName(name) else { throw badInput("name must be one plain file name") }
    var sourceURL: URL?
    if isUpload {
      guard let uri = sourceUri, let url = URL(string: uri), url.isFileURL else { throw badInput("sourceUri must be a file:// URL") }
      sourceURL = url
    }
    return ValidTransferRequest(transferId: id, token: token, host: endpoint.host, port: endpoint.port, pin: endpoint.pin,
                                chunkSize: Int(chunkSize), connections: Int(connections), name: name, size: Int64(size),
                                sourceURL: sourceURL)
  }
}

private func wholeNumber(_ value: Double, _ field: String, in range: ClosedRange<Double>) throws -> Double {
  guard value.isFinite, value.rounded() == value, range.contains(value) else {
    throw badInput("\(field) must be a whole number from \(Int64(range.lowerBound)) to \(Int64(range.upperBound))")
  }
  return value
}

private func badInput(_ detail: String) -> TransferFailure { TransferFailure(.badInput, "Invalid transfer request: \(detail).") }
