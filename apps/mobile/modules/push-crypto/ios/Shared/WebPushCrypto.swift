import CryptoKit
import Foundation

/// Entschlüsselung von Web Push (RFC 8291, `aes128gcm` nach RFC 8188) wie `apps/desktop/src-tauri/src/ece.rs`.
/// Dieser Ordner wird zweimal übersetzt: im Modul der App und in der Notification Service Extension. Er darf deshalb
/// nichts aus ExpoModulesCore verwenden.
enum WebPushCrypto {
  struct Keys {
    /// P-256, 32 Byte
    let privateKey: Data
    /// unkomprimiert, 65 Byte
    let publicKey: Data
    let auth: Data
  }

  enum Failure: Error {
    case header, key, decrypt, padding
  }

  private static let tagLength = 16
  private static let headerLength = 16 + 4 + 1

  static func generateKeys() -> Keys {
    let key = P256.KeyAgreement.PrivateKey()
    let auth = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
    return Keys(privateKey: key.rawRepresentation, publicKey: key.publicKey.x963Representation, auth: auth)
  }

  static func decrypt(privateKey: Data, auth: Data, body: Data) throws -> Data {
    let bytes = [UInt8](body)
    guard bytes.count >= headerLength else { throw Failure.header }
    let salt = Data(bytes[0..<16])
    let recordSize = bytes[16..<20].reduce(0) { $0 << 8 | Int($1) }
    let start = headerLength + Int(bytes[20])
    // Kleinste erlaubte Satzgröße: ein Byte Trenner plus Tag (RFC 8188 § 2)
    guard recordSize > tagLength, bytes.count >= start else { throw Failure.header }
    guard let own = try? P256.KeyAgreement.PrivateKey(rawRepresentation: privateKey),
      let sender = try? P256.KeyAgreement.PublicKey(x963Representation: Data(bytes[headerLength..<start])),
      let secret = try? own.sharedSecretFromKeyAgreement(with: sender)
    else { throw Failure.key }

    // RFC 8291 § 3.4: Auth-Secret und ECDH zum IKM verbinden, dann RFC 8188 mit dem Salt
    let info = Data("WebPush: info\0".utf8) + own.publicKey.x963Representation + sender.x963Representation
    let ikm = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: auth, sharedInfo: info, outputByteCount: 32)
    func derive(_ label: String, _ length: Int) -> SymmetricKey {
      HKDF<SHA256>.deriveKey(inputKeyMaterial: ikm, salt: salt, info: Data(label.utf8), outputByteCount: length)
    }
    let key = derive("Content-Encoding: aes128gcm\0", 16)
    let baseNonce = derive("Content-Encoding: nonce\0", 12).withUnsafeBytes { [UInt8]($0) }

    guard start < bytes.count else { throw Failure.decrypt }
    var out = Data()
    var offset = start
    var sequence: UInt64 = 0
    while offset < bytes.count {
      let end = min(offset + recordSize, bytes.count)
      let last = end == bytes.count
      guard end - offset > tagLength else { throw Failure.decrypt }
      var nonce = baseNonce
      for i in 0..<8 { nonce[4 + i] ^= UInt8(truncatingIfNeeded: sequence >> UInt64(8 * (7 - i))) }
      guard
        let box = try? AES.GCM.SealedBox(
          nonce: AES.GCM.Nonce(data: nonce), ciphertext: bytes[offset..<(end - tagLength)], tag: bytes[(end - tagLength)..<end]),
        let plain = try? AES.GCM.open(box, using: key)
      else { throw Failure.decrypt }
      let record = [UInt8](plain)
      // Hinter dem Trennbyte (2 = letzter Satz, sonst 1) stehen nur Nullen
      guard let delimiter = record.lastIndex(where: { $0 != 0 }), record[delimiter] == (last ? 2 : 1) else {
        throw Failure.padding
      }
      out.append(contentsOf: record[0..<delimiter])
      offset = end
      sequence += 1
    }
    return out
  }
}

enum Base64Url {
  static func encode(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  static func decode(_ text: String) -> Data? {
    var s = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
      .replacingOccurrences(of: "=", with: "")
    s += String(repeating: "=", count: (4 - s.count % 4) % 4)
    return Data(base64Encoded: s)
  }
}
