package org.clubforge.share

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.webkit.MimeTypeMap
import android.widget.FrameLayout
import android.widget.ProgressBar
import java.io.File
import java.util.UUID
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/**
 * Nimmt Geteiltes an (F-CHAT-12), legt es in den Cache der App und holt sie nach vorn. Kopiert wird hier und sofort: Die
 * Leseerlaubnis der anderen App gilt nur, solange diese Activity lebt. Format wie `ShareMeta` in packages/core/src/share.ts.
 */
class ShareActivity : Activity() {
  @Volatile private var gone = false

  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    setContentView(FrameLayout(this).apply {
      addView(ProgressBar(context), FrameLayout.LayoutParams(FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    })
    val incoming = intent
    thread {
      val ok = runCatching { take(incoming) }.getOrDefault(false)
      runOnUiThread {
        if (ok && !gone) startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("org.clubforge.app://share")).setPackage(packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
      }
    }
  }

  override fun onDestroy() {
    gone = true
    super.onDestroy()
  }

  private fun take(from: Intent): Boolean {
    val uris = streams(from)
    val text = from.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty().take(MAX_TEXT)
    if (uris.isEmpty() && text.isBlank()) return false
    val id = UUID.randomUUID().toString()
    val now = System.currentTimeMillis()
    val inbox = File(cacheDir, "share-inbox")
    val tmp = File(inbox, "$now-$id.tmp")
    tmp.mkdirs()
    try {
      val files = JSONArray()
      uris.forEachIndexed { i, uri -> files.put(copy(uri, i, tmp, from.type.takeIf { uris.size == 1 })) }
      val meta = JSONObject()
        .put("id", id).put("at", now)
        .put("title", from.getStringExtra(Intent.EXTRA_SUBJECT).orEmpty().take(MAX_TEXT))
        .put("text", text).put("url", "").put("files", files)
      File(tmp, "meta.json").writeText(meta.toString())
      // Erst fertig umbenennen: Die App sieht nie einen halben Vorgang
      return !gone && tmp.renameTo(File(inbox, id))
    } finally {
      if (tmp.exists()) tmp.deleteRecursively()
    }
  }

  @Suppress("DEPRECATION")
  private fun streams(from: Intent): List<Uri> = when {
    from.action != Intent.ACTION_SEND_MULTIPLE ->
      listOfNotNull(if (Build.VERSION.SDK_INT >= 33) from.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else from.getParcelableExtra(Intent.EXTRA_STREAM))
    Build.VERSION.SDK_INT >= 33 -> from.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
    else -> from.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
  }.filterNotNull()

  /**
   * Nur Inhalte anderer Apps. `file:` und eigene Provider liest diese Activity mit den Rechten der App: Eine fremde App könnte
   * sonst deren private Dateien als „geteilt“ einreichen. Vor dem `@` kann die Kennung eines Arbeitsprofils stehen.
   */
  private fun foreign(uri: Uri): Boolean {
    if (uri.scheme != "content") return false
    val authority = uri.authority?.substringAfterLast('@') ?: return false
    return packageManager.resolveContentProvider(authority, 0)?.packageName != packageName
  }

  private fun copy(uri: Uri, index: Int, dir: File, hint: String?): JSONObject {
    val meta = JSONObject().put("name", "").put("type", "").put("size", 0).put("stored", false)
    if (!foreign(uri)) return meta
    val type = runCatching { contentResolver.getType(uri) }.getOrNull() ?: hint?.takeIf { '*' !in it } ?: ""
    var name = ""
    runCatching {
      contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
        if (it.moveToFirst()) {
          name = it.getString(0).orEmpty()
          if (!it.isNull(1)) meta.put("size", it.getLong(1))
        }
      }
    }
    // Der Name kommt von der anderen App und wird nur angezeigt; auf der Platte zählt die laufende Nummer
    val ext = Regex("\\.([a-z0-9]{1,8})$").find(name.lowercase())?.groupValues?.get(1) ?: MimeTypeMap.getSingleton().getExtensionFromMimeType(type)
    if (name.isNotEmpty() && ext != null && !name.lowercase().endsWith(".$ext")) name = "$name.$ext"
    meta.put("name", name.take(255)).put("type", type)
    if (index >= MAX_FILES) return meta
    val file = if (ext != null) "$index.$ext" else "$index"
    val target = File(dir, file)
    val size = runCatching { contentResolver.openInputStream(uri)?.use { input ->
      target.outputStream().use { out ->
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          total += n
          if (gone || total > MAX_BYTES) error("abgebrochen")
          out.write(buffer, 0, n)
        }
        total
      }
    } }.getOrNull()
    if (size == null) {
      target.delete()
      return meta
    }
    return meta.put("size", size).put("stored", true).put("file", file)
  }

  private companion object {
    const val MAX_FILES = 10
    const val MAX_BYTES = 1024L * 1024 * 1024
    const val MAX_TEXT = 200_000
  }
}
