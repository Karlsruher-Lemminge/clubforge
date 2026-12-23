import Foundation
import Security

/// Alles, was die Extension zu einem Endpunkt braucht. Nie Anmelde-Tokens: Die liegen in expo-secure-store außerhalb
/// der gemeinsamen Zugriffsgruppe.
struct PushRecord: Codable, Equatable {
  let endpointId: String
  let host: String
  var club: String
  let privateKey: Data
  let auth: Data
}

/// Schlüssel und Zähler je Verein in der Keychain-Gruppe, die App und Extension teilen. Der Name der Gruppe trägt das
/// Team-Präfix und steht deshalb in der Info.plist beider Ziele (`CFPushKeychainGroup`, Config-Plugin).
struct PushStore {
  static let groupKey = "CFPushKeychainGroup"
  private static let recordService = "org.clubforge.push.keys"
  private static let badgeService = "org.clubforge.push.badge"

  let group: String

  /// Ohne Gruppe (`CF_NATIVE_PUSH=0`) gibt es keine Ablage.
  static var shared: PushStore? {
    guard let group = Bundle.main.object(forInfoDictionaryKey: groupKey) as? String, !group.isEmpty else { return nil }
    return PushStore(group: group)
  }

  /// Je Verein gilt genau ein Endpunkt; ein neuer löst den alten ab.
  func save(_ record: PushRecord) throws {
    try write(Self.recordService, record.endpointId, JSONEncoder().encode(record))
    for r in records() where r.host == record.host && r.endpointId != record.endpointId {
      delete(Self.recordService, r.endpointId)
    }
  }

  func find(_ endpointId: String) -> PushRecord? {
    read(Self.recordService, endpointId).flatMap { try? JSONDecoder().decode(PushRecord.self, from: $0) }
  }

  func records() -> [PushRecord] {
    all(Self.recordService).compactMap { try? JSONDecoder().decode(PushRecord.self, from: $0.data) }
  }

  func setClub(_ host: String, _ club: String) throws {
    for var r in records() where r.host == host && r.club != club {
      r.club = club
      try save(r)
    }
  }

  func removeHost(_ host: String) {
    for r in records() where r.host == host { delete(Self.recordService, r.endpointId) }
    delete(Self.badgeService, host)
  }

  func setBadge(_ host: String, _ count: Int) throws {
    if count > 0 {
      try write(Self.badgeService, host, Data(String(count).utf8))
    } else {
      delete(Self.badgeService, host)
    }
  }

  func totalBadge() -> Int {
    all(Self.badgeService).reduce(0) { $0 + (String(data: $1.data, encoding: .utf8).flatMap(Int.init) ?? 0) }
  }

  // MARK: - Keychain

  private func query(_ service: String, _ account: String? = nil) -> [CFString: Any] {
    var q: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccessGroup: group]
    if let account { q[kSecAttrAccount] = account }
    return q
  }

  private func write(_ service: String, _ account: String, _ data: Data) throws {
    // Nach dem ersten Entsperren lesbar, damit Mitteilungen auch auf dem gesperrten Gerät ankommen; nie im Backup
    let values: [CFString: Any] = [kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    var status = SecItemUpdate(query(service, account) as CFDictionary, values as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query(service, account).merging(values) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }

  private func read(_ service: String, _ account: String) -> Data? {
    var q = query(service, account)
    q[kSecReturnData] = true
    var out: CFTypeRef?
    return SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess ? out as? Data : nil
  }

  private func all(_ service: String) -> [(account: String, data: Data)] {
    var q = query(service)
    q[kSecReturnData] = true
    q[kSecReturnAttributes] = true
    q[kSecMatchLimit] = kSecMatchLimitAll
    var out: CFTypeRef?
    guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let items = out as? [[CFString: Any]] else { return [] }
    return items.compactMap { i in
      guard let account = i[kSecAttrAccount] as? String, let data = i[kSecValueData] as? Data else { return nil }
      return (account, data)
    }
  }

  private func delete(_ service: String, _ account: String) {
    SecItemDelete(query(service, account) as CFDictionary)
  }
}
