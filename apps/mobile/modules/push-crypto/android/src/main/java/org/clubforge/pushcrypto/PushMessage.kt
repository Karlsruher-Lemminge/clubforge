package org.clubforge.pushcrypto

import org.json.JSONException
import org.json.JSONObject

/** Inhalt einer entschlüsselten Mitteilung (`delivery._prepare_push`), geprüft und für die Anzeige aufbereitet. */
data class PushMessage(
  val title: String,
  val body: String?,
  /** Immer ein Pfad innerhalb des Vereins, nie eine fremde Adresse */
  val url: String,
  val tag: String?,
  /** Auftrag des Servers, bei einer Wiederholung gleich; fehlt bei älteren Servern */
  val id: String?,
  /** Ungelesenes dieses Vereins; fehlt bei älteren Servern */
  val badge: Int?,
) {
  companion object {
    fun parse(plain: String, club: String, host: String, multi: Boolean): PushMessage? {
      val raw = try {
        JSONObject(plain)
      } catch (_: JSONException) {
        return null
      }
      val name = club.ifEmpty { host }
      val title = text(raw.opt("title"))
      return PushMessage(
        title = if (title == null) name else if (multi) "$name: $title" else title,
        body = text(raw.opt("body")),
        url = localPath(raw.opt("url") as? String, host),
        tag = text(raw.opt("tag")),
        id = text(raw.opt("id")),
        badge = (raw.opt("badge") as? Int)?.takeIf { it >= 0 },
      )
    }

    private fun text(value: Any?): String? = (value as? String)?.takeIf { it.isNotBlank() }

    /** Wie `local_path` der Desktop-App (gateway.rs) und `notificationclick` in sw.js. */
    fun localPath(url: String?, host: String): String {
      val path = url?.removePrefix("https://$host") ?: return "/"
      return if (path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\")) path else "/"
    }
  }
}
