import UserNotifications

/// Entschlüsselt eine Mitteilung, bevor iOS sie anzeigt. Scheitert etwas (unbekannter Endpunkt, nach einem Neustart noch
/// nicht entsperrt, Inhalt kaputt), bleibt der neutrale Text aus der APNs-Nachricht stehen.
final class NotificationService: UNNotificationServiceExtension {
  private var handler: ((UNNotificationContent) -> Void)?
  private var original: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    handler = contentHandler
    original = request.content
    finish(decrypted(request.content) ?? request.content)
  }

  override func serviceExtensionTimeWillExpire() {
    if let original { finish(original) }
  }

  private func finish(_ content: UNNotificationContent) {
    handler?(content)
    handler = nil
  }

  private func decrypted(_ content: UNNotificationContent) -> UNNotificationContent? {
    guard let cf = content.userInfo["cf"] as? [String: Any], cf["v"] as? Int == 1,
      let endpointId = cf["e"] as? String, let body = (cf["b"] as? String).flatMap(Base64Url.decode),
      let store = PushStore.shared, let record = store.find(endpointId),
      let plain = try? WebPushCrypto.decrypt(privateKey: record.privateKey, auth: record.auth, body: body),
      let message = PushMessage.parse(
        plain, club: record.club, host: record.host, multi: Set(store.records().map(\.host)).count > 1),
      let out = content.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    out.title = message.title
    out.body = message.body ?? ""
    out.sound = .default
    out.threadIdentifier = record.host + "|" + (message.tag ?? "")
    out.userInfo = ["cf_open": ["host": record.host, "url": message.url]]
    if let badge = message.badge, (try? store.setBadge(record.host, badge)) != nil {
      out.badge = NSNumber(value: store.totalBadge())
    }
    return out
  }
}
