package org.clubforge.pushcrypto

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener

/** Expo findet die Klasse beim Autolinking. Der Listener steht, bevor es JavaScript gibt. */
class PushCryptoPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context) = listOf(object : ReactActivityLifecycleListener {
    override fun onCreate(activity: Activity, savedInstanceState: Bundle?) = PushOpen.offer(activity, activity.intent)

    override fun onNewIntent(intent: Intent): Boolean {
      PushOpen.offer(activityContext, intent)
      return false
    }
  })
}

/**
 * Ziel der angetippten Mitteilung, bis die App es abholt. Hat das System die App im Hintergrund beendet, baut es die
 * Activity mit ihrem alten Intent neu auf und reicht den neuen über `onNewIntent` nach, lange bevor JavaScript lauscht.
 */
internal object PushOpen {
  private var waiting: Map<String, String>? = null
  private var listener: ((Map<String, String>) -> Unit)? = null

  @Synchronized
  fun offer(context: Context, intent: Intent?) {
    val host = intent?.getStringExtra(PushNotifier.EXTRA_HOST) ?: return
    val id = intent.getStringExtra(PushNotifier.EXTRA_ID)
    // Der alte Intent trägt sein Ziel noch, auch nach einem Neustart des Prozesses: jedes Antippen nur einmal
    val prefs = context.getSharedPreferences("cf-push", Context.MODE_PRIVATE)
    if (prefs.getString("opened", null) == id) return
    prefs.edit().putString("opened", id).apply()
    val open = mapOf("host" to host, "url" to (intent.getStringExtra(PushNotifier.EXTRA_URL) ?: "/"))
    listener?.invoke(open) ?: run { waiting = open }
  }

  @Synchronized
  fun listen(fn: ((Map<String, String>) -> Unit)?) {
    listener = fn
  }

  @Synchronized
  fun take(): Map<String, String>? = waiting.also { waiting = null }
}
