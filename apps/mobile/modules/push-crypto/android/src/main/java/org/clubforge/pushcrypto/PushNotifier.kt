package org.clubforge.pushcrypto

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.util.Log
import androidx.core.app.NotificationCompat
import java.security.MessageDigest
import java.util.UUID

/**
 * Zeigt Mitteilungen an, ohne JavaScript und noch innerhalb von `onMessageReceived`. Es erscheint **immer** eine: FCM
 * stuft Apps herab, deren dringende Nachrichten nichts anzeigen, und dann kämen auch die übrigen verspätet.
 */
class PushNotifier(private val context: Context) {
  private val manager = context.getSystemService(NotificationManager::class.java)

  fun show(data: Map<String, String>) {
    val known = try {
      decrypt(data)
    } catch (e: Exception) {
      Log.w(TAG, "Mitteilung nicht lesbar: ${e.javaClass.simpleName}") // nie Inhalte ins Log
      null
    }
    if (known == null) {
      post(GENERAL, context.getString(R.string.cf_push_channel), GENERAL, context.getString(R.string.cf_push_title),
        context.getString(R.string.cf_push_body), null, null)
      return
    }
    val (record, message) = known
    val key = "${record.host}|${message.tag ?: message.id ?: UUID.randomUUID()}"
    post(channelId(record.host), record.club.ifEmpty { record.host }, key, message.title, message.body, record.host, message.url)
  }

  private fun decrypt(data: Map<String, String>): Pair<PushRecord, PushMessage>? {
    if (data["cf_v"] != "1") return null
    val store = PushStore(context)
    val record = store.find(data["cf_e"] ?: return null) ?: return null
    val body = Base64Url.decode(data["cf_b"] ?: return null)
    val plain = WebPushCrypto.decrypt(record.privateKey, record.publicKey, record.auth, body).decodeToString()
    val multi = store.records().distinctBy { it.host }.size > 1
    return PushMessage.parse(plain, record.club, record.host, multi)?.let { record to it }
  }

  private fun post(channel: String, channelName: String, key: String, title: String, body: String?, host: String?, url: String?) {
    // Je Verein ein Kanal: So lässt sich ein Verein in den Systemeinstellungen leiser stellen
    manager.createNotificationChannel(NotificationChannel(channel, channelName, NotificationManager.IMPORTANCE_HIGH))
    val open = Intent(ACTION_OPEN)
      .setComponent(context.packageManager.getLaunchIntentForPackage(context.packageName)?.component)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      .putExtra(EXTRA_HOST, host)
      .putExtra(EXTRA_URL, url)
      .putExtra(EXTRA_ID, UUID.randomUUID().toString())
    // Extras unterscheiden PendingIntents nicht, deshalb eine eigene Nummer je Mitteilung
    val tap = PendingIntent.getActivity(
      context, key.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(icon())
      .setContentTitle(title)
      .setContentText(body)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setCategory(NotificationCompat.CATEGORY_MESSAGE)
      .setAutoCancel(true)
      .setContentIntent(tap)
    if (body != null) builder.setStyle(NotificationCompat.BigTextStyle().bigText(body))
    if (host != null) builder.addExtras(android.os.Bundle().apply { putString(EXTRA_HOST, host) })
    manager.notify(key, 0, builder.build())
  }

  /** Beim Abmelden: Mitteilungen des Vereins vom Sperrbildschirm und seinen Kanal aus den Einstellungen nehmen. */
  fun removeHost(host: String) {
    for (n in manager.activeNotifications) {
      if (n.notification.extras.getString(EXTRA_HOST) == host) manager.cancel(n.tag, n.id)
    }
    manager.deleteNotificationChannel(channelId(host))
  }

  /** Weißes Symbol aus dem Plugin von expo-notifications, sonst das App-Symbol. */
  private fun icon(): Int {
    val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
    return info.metaData?.getInt(META_ICON)?.takeIf { it != 0 } ?: info.icon
  }

  private fun channelId(host: String) =
    "club." + MessageDigest.getInstance("SHA-256").digest(host.toByteArray()).take(8).joinToString("") { "%02x".format(it) }

  companion object {
    private const val TAG = "PushCrypto"
    private const val GENERAL = "general"
    private const val META_ICON = "expo.modules.notifications.default_notification_icon"
    const val ACTION_OPEN = "org.clubforge.push.OPEN"
    const val EXTRA_HOST = "cf_host"
    const val EXTRA_URL = "cf_url"
    const val EXTRA_ID = "cf_id"
  }
}
