import XCTest

@testable import PushCryptoShared

/// Dieselben Fälle prüfen Kotlin (android/src/test) und die Desktop-App (ece.rs).
final class VectorTests: XCTestCase {
  private func vectors(_ key: String) throws -> [[String: Any]] {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../vectors.json")
    let root = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
    return try XCTUnwrap(root?[key] as? [[String: Any]])
  }

  private func bytes(_ v: [String: Any], _ key: String) throws -> Data {
    try XCTUnwrap(Base64Url.decode(XCTUnwrap(v[key] as? String)))
  }

  func testDecrypt() throws {
    let cases = try vectors("decrypt")
    XCTAssertGreaterThan(cases.count, 10)
    for v in cases {
      let name = v["name"] as? String ?? "?"
      let result = Result {
        try WebPushCrypto.decrypt(privateKey: bytes(v, "private_key"), auth: bytes(v, "auth"), body: bytes(v, "body"))
      }
      if let plain = v["plain"] as? String {
        XCTAssertEqual(String(data: try result.get(), encoding: .utf8), plain, name)
      } else {
        XCTAssertThrowsError(try result.get(), name)
      }
    }
  }

  func testMessages() throws {
    let cases = try vectors("messages")
    XCTAssertGreaterThan(cases.count, 10)
    for v in cases {
      let name = v["name"] as? String ?? "?"
      let message = PushMessage.parse(
        Data(try XCTUnwrap(v["plain"] as? String).utf8), club: try XCTUnwrap(v["club"] as? String),
        host: try XCTUnwrap(v["host"] as? String), multi: v["multi"] as? Bool ?? false)
      guard let expect = v["expect"] as? [String: Any] else {
        XCTAssertNil(message, name)
        continue
      }
      let m = try XCTUnwrap(message, name)
      XCTAssertEqual(m.title, expect["title"] as? String, name)
      XCTAssertEqual(m.body, expect["body"] as? String, name)
      XCTAssertEqual(m.url, expect["url"] as? String, name)
      XCTAssertEqual(m.tag, expect["tag"] as? String, name)
      XCTAssertEqual(m.badge, expect["badge"] as? Int, name)
    }
  }

  func testGeneratedKeys() throws {
    let k = WebPushCrypto.generateKeys()
    XCTAssertEqual(k.privateKey.count, 32)
    XCTAssertEqual(k.publicKey.count, 65)
    XCTAssertEqual(k.publicKey.first, 4)
    XCTAssertEqual(k.auth.count, 16)
    XCTAssertNotEqual(k.auth, WebPushCrypto.generateKeys().auth)
  }

  func testRecordRoundtrip() throws {
    let k = WebPushCrypto.generateKeys()
    let r = PushRecord(endpointId: "e1", host: "nord.example.org", club: "Verein Nord", privateKey: k.privateKey, auth: k.auth)
    XCTAssertEqual(try JSONDecoder().decode(PushRecord.self, from: JSONEncoder().encode(r)), r)
  }
}
