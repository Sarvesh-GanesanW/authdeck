import CryptoKit
import Security
import XCTest
@testable import AuthdeckTransferEngine

final class PinningTests: XCTestCase {
  private func fixture(_ name: String) throws -> Data {
    let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: nil, subdirectory: "Fixtures"))
    return try Data(contentsOf: url)
  }

  func testPinOfTheAgentCertificateMatchesTheAgentsOwnPin() throws {
    let certificate = try XCTUnwrap(SecCertificateCreateWithData(nil, try fixture("agent-cert.der") as CFData))
    let agentPin = String(decoding: try fixture("agent-cert.pin"), as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)

    XCTAssertEqual(SpkiPin.ofCertificate(certificate)?.hex, agentPin)
  }

  func testPinOfAPointIsTheHashOfItsSubjectPublicKeyInfo() {
    let key = P256.Signing.PrivateKey().publicKey
    let expected = lowercaseHex(SHA256.hash(data: key.derRepresentation))

    XCTAssertEqual(SpkiPin.ofP256Point(key.x963Representation).hex, expected)
  }

  func testAnotherKeyGivesAnotherPin() {
    let first = SpkiPin.ofP256Point(P256.Signing.PrivateKey().publicKey.x963Representation)
    let second = SpkiPin.ofP256Point(P256.Signing.PrivateKey().publicKey.x963Representation)

    XCTAssertNotEqual(first, second)
  }

  func testPinMustBe64LowercaseHexCharacters() {
    let valid = String(repeating: "ab", count: 32)
    XCTAssertNotNil(SpkiPin(hex: valid))
    XCTAssertNil(SpkiPin(hex: valid.uppercased()))
    XCTAssertNil(SpkiPin(hex: String(valid.dropLast())))
    XCTAssertNil(SpkiPin(hex: valid + "a"))
    XCTAssertNil(SpkiPin(hex: "KNG6ij8o3Mr5KydQwvDgw8IlkTgUACjA/0xDZEZkIao="), "base64 is not accepted")
  }
}
