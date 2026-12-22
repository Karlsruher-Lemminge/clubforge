package org.clubforge.pushcrypto

import android.content.Context
import android.content.Intent
import com.google.firebase.FirebaseApp
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class PushCryptoModule : Module() {
  private val context: Context get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  fun tokenChanged(token: String) {
    runCatching { sendEvent("onToken", mapOf("token" to token)) }
  }

  override fun definition() = ModuleDefinition {
    Name("PushCrypto")
    Events("onOpen", "onToken")

    OnCreate { active = this@PushCryptoModule }
    OnDestroy { if (active === this@PushCryptoModule) active = null }

    // Ohne google-services.json im Build gibt es kein Firebase und damit kein Token
    Function("isAvailable") { FirebaseApp.getApps(context).isNotEmpty() }
    Function("environment") { "production" }

    AsyncFunction("createKeys") { endpointId: String, host: String, club: String ->
      val keys = WebPushCrypto.generateKeys()
      PushStore(context).save(PushRecord(endpointId, host, club, keys.privateKey, keys.publicKey, keys.auth))
      mapOf("p256dh" to Base64Url.encode(keys.publicKey), "auth" to Base64Url.encode(keys.auth))
    }
    AsyncFunction("hasKeys") { endpointId: String -> PushStore(context).find(endpointId) != null }
    AsyncFunction("setClub") { host: String, club: String -> PushStore(context).setClub(host, club) }
    AsyncFunction("removeClub") { host: String ->
      PushStore(context).removeHost(host)
      PushNotifier(context).removeHost(host)
    }
    // Android kennt keine Zahl am App-Symbol; die Launcher zeigen offene Mitteilungen selbst als Punkt
    AsyncFunction("setBadge") { _: String, _: Int -> }

    OnNewIntent { intent -> openOf(intent)?.let { sendEvent("onOpen", it) } }

    /** Kaltstart über eine Mitteilung: Ziel einmal herausgeben, damit ein Neuaufbau der Oberfläche nicht wieder springt. */
    Function("takeOpen") {
      val intent = appContext.currentActivity?.intent
      val fromHistory = intent != null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
      openOf(intent)?.takeIf { !fromHistory }.also {
        intent?.removeExtra(PushNotifier.EXTRA_HOST)
        intent?.removeExtra(PushNotifier.EXTRA_URL)
      }
    }
  }

  private fun openOf(intent: Intent?): Map<String, String>? {
    val host = intent?.getStringExtra(PushNotifier.EXTRA_HOST) ?: return null
    return mapOf("host" to host, "url" to (intent.getStringExtra(PushNotifier.EXTRA_URL) ?: "/"))
  }

  companion object {
    @Volatile
    var active: PushCryptoModule? = null
  }
}
