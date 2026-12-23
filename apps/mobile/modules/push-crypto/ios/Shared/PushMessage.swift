import Foundation

/// Inhalt einer entschlüsselten Mitteilung (`delivery._prepare_push`), geprüft und für die Anzeige aufbereitet.
struct PushMessage: Equatable {
  let title: String
  let body: String?
  /// Immer ein Pfad innerhalb des Vereins, nie eine fremde Adresse
  let url: String
  let tag: String?
  /// Ungelesenes dieses Vereins; fehlt bei älteren Servern
  let badge: Int?

  static func parse(_ plain: Data, club: String, host: String, multi: Bool) -> PushMessage? {
    guard let raw = try? JSONSerialization.jsonObject(with: plain) as? [String: Any] else { return nil }
    let name = club.isEmpty ? host : club
    let title = text(raw["title"])
    return PushMessage(
      title: title.map { multi ? "\(name): \($0)" : $0 } ?? name,
      body: text(raw["body"]),
      url: localPath(raw["url"] as? String, host: host),
      tag: text(raw["tag"]),
      badge: count(raw["badge"]))
  }

  private static func text(_ value: Any?) -> String? {
    guard let s = value as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return s
  }

  private static func count(_ value: Any?) -> Int? {
    // JSON-Wahrheitswerte kommen als NSNumber und wären sonst 0 oder 1
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), let i = Int(exactly: n.doubleValue), i >= 0
    else { return nil }
    return i
  }

  /// Wie `local_path` der Desktop-App (gateway.rs) und `notificationclick` in sw.js.
  static func localPath(_ url: String?, host: String) -> String {
    guard var path = url else { return "/" }
    let own = "https://\(host)"
    if path.hasPrefix(own) {
      path = String(path.dropFirst(own.count))
      if path.isEmpty { return "/" }
    }
    guard path.hasPrefix("/"), !path.hasPrefix("//"), !path.hasPrefix("/\\") else { return "/" }
    return path
  }
}
