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

/// base64 SHA-256 of the leaf certificate's SPKI, or nil when the leaf is not a P-256 key.
func spkiSha256(of trust: SecTrust) -> String? {
    guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
          let leaf = chain.first,
          let key = SecCertificateCopyKey(leaf),
          let attributes = SecKeyCopyAttributes(key) as? [CFString: Any],
          attributes[kSecAttrKeyType] as? String == (kSecAttrKeyTypeECSECPrimeRandom as String),
          attributes[kSecAttrKeySizeInBits] as? Int == p256KeyBits,
          let point = SecKeyCopyExternalRepresentation(key, nil) as Data?
    else { return nil }
    let spki = Data(p256SpkiHeader) + point
    return Data(SHA256.hash(data: spki)).base64EncodedString()
}

/// Answers a server-trust challenge by the pin alone: the agent's key, received over the Noise
/// link, is the identity. CA, dates and host name do not apply to a self-signed certificate on
/// an IP address. (On iOS, ATS still needs NSAllowsLocalNetworking for an IP address.)
func answerPinned(
    _ challenge: URLAuthenticationChallenge,
    pin: String,
    completion: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
          let trust = challenge.protectionSpace.serverTrust
    else { return completion(.performDefaultHandling, nil) }
    guard spkiSha256(of: trust) == pin else {
        PinFailures.record()
        return completion(.cancelAuthenticationChallenge, nil)
    }
    completion(.useCredential, URLCredential(trust: trust))
}

/// URLSession reports a cancelled challenge only as "cancelled"; this remembers that the cause was the pin.
enum PinFailures {
    private static let lock = NSLock()
    private static var count = 0
    static func record() { lock.withLock { count += 1 } }
    static var any: Bool { lock.withLock { count > 0 } }
}
