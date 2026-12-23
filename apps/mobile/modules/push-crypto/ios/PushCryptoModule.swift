import ExpoModulesCore
import UserNotifications

/// Antippen und Token kommen auf iOS über expo-notifications; hier nur Schlüssel und Zähler.
public class PushCryptoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PushCrypto")
    Events("onOpen", "onToken")

    Function("isAvailable") { PushStore.shared != nil }
    Function("environment") { Self.environment }

    AsyncFunction("createKeys") { (endpointId: String, host: String, club: String) -> [String: String] in
      guard let store = PushStore.shared else { throw Unavailable() }
      let keys = WebPushCrypto.generateKeys()
      try store.save(PushRecord(endpointId: endpointId, host: host, club: club, privateKey: keys.privateKey, auth: keys.auth))
      return ["p256dh": Base64Url.encode(keys.publicKey), "auth": Base64Url.encode(keys.auth)]
    }
    AsyncFunction("hasKeys") { (endpointId: String) -> Bool in PushStore.shared?.find(endpointId) != nil }
    AsyncFunction("setClub") { (host: String, club: String) in try PushStore.shared?.setClub(host, club) }
    AsyncFunction("removeClub") { (host: String) in
      PushStore.shared?.removeHost(host)
      Self.showBadge()
      let center = UNUserNotificationCenter.current()
      center.getDeliveredNotifications { shown in
        let own = shown.filter { ($0.request.content.userInfo["cf_open"] as? [String: String])?["host"] == host }
        center.removeDeliveredNotifications(withIdentifiers: own.map(\.request.identifier))
      }
    }
    AsyncFunction("setBadge") { (host: String, count: Int) in
      try PushStore.shared?.setBadge(host, count)
      Self.showBadge()
    }

    Function("takeOpen") { () -> [String: String]? in nil }
  }

  private static func showBadge() {
    guard let store = PushStore.shared else { return }
    UNUserNotificationCenter.current().setBadgeCount(store.totalBadge())
  }

  /// Apple trennt Tokens nach Umgebung. Entwicklungs-Builds tragen ihr Profil bei sich, Builds aus dem Store keines.
  private static let environment: String = {
    #if targetEnvironment(simulator)
      return "sandbox"
    #else
      guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
        let raw = try? Data(contentsOf: url), let text = String(data: raw, encoding: .isoLatin1),
        let key = text.range(of: "<key>aps-environment</key>"),
        let end = text.range(of: "</string>", range: key.upperBound..<text.endIndex)
      else { return "production" }
      return text[key.upperBound..<end.lowerBound].contains("development") ? "sandbox" : "production"
    #endif
  }()

  private final class Unavailable: Exception {
    override var reason: String { "Build ohne Mitteilungen (CF_NATIVE_PUSH=0)" }
  }
}
