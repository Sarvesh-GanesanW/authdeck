import CryptoKit
import Foundation
import Security

/// DER header of a P-256 SubjectPublicKeyInfo (RFC 5480): SEQUENCE { AlgorithmIdentifier
/// { id-ecPublicKey, prime256v1 }, BIT STRING }. Security hands out only the raw 65-byte point,
/// so the SPKI the agent hashed is this header plus that point.
private let p256SpkiHeader: [UInt8] = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08, 0x2A,
  0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]
private let p256KeyBits = 256
private let sha256HexLength = 64

func lowercaseHex(_ bytes: some Sequence<UInt8>) -> String {
  bytes.map { String(format: "%02x", $0) }.joined()
}

/// The agent's key pin: lowercase hex SHA-256 of its certificate's SubjectPublicKeyInfo.
struct SpkiPin: Equatable {
  let hex: String

  /// Nil unless `hex` is exactly 64 lowercase hex characters.
  init?(hex: String) {
    let isHex = hex.utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) }
    guard hex.utf8.count == sha256HexLength, isHex else { return nil }
    self.hex = hex
  }

  /// The pin of an uncompressed P-256 point (65 bytes, `04 || X || Y`).
  static func ofP256Point(_ point: Data) -> SpkiPin {
    SpkiPin(hex: lowercaseHex(SHA256.hash(data: Data(p256SpkiHeader) + point)))!
  }

  /// The pin of the leaf certificate in `trust`, or nil when the leaf is not a P-256 key.
  static func ofLeaf(in trust: SecTrust) -> SpkiPin? {
    guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first else { return nil }
    return ofCertificate(leaf)
  }

  static func ofCertificate(_ certificate: SecCertificate) -> SpkiPin? {
    guard let key = SecCertificateCopyKey(certificate),
          let attributes = SecKeyCopyAttributes(key) as? [CFString: Any],
          attributes[kSecAttrKeyType] as? String == (kSecAttrKeyTypeECSECPrimeRandom as String),
          attributes[kSecAttrKeySizeInBits] as? Int == p256KeyBits,
          let point = SecKeyCopyExternalRepresentation(key, nil) as Data?
    else { return nil }
    return ofP256Point(point)
  }
}

/// How to answer a TLS challenge for the agent's transfer port.
enum PinVerdict: Equatable {
  /// Not a server-trust challenge: let URLSession handle it.
  case notServerTrust
  case trusted
  case mismatch
}

/// Judges a server-trust challenge by the pin alone: the agent's key, received over the Noise link,
/// is the identity. CA, dates and host name do not apply to a self-signed certificate on an IP
/// address.
func verdict(for challenge: URLAuthenticationChallenge, pin: SpkiPin) -> PinVerdict {
  guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
        let trust = challenge.protectionSpace.serverTrust
  else { return .notServerTrust }
  return SpkiPin.ofLeaf(in: trust) == pin ? .trusted : .mismatch
}
