package org.clubforge.pushcrypto

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Alles, was der Dienst zu einem Endpunkt braucht. Nie Anmelde-Tokens: Die liegen getrennt in expo-secure-store. */
class PushRecord(
  val endpointId: String,
  val host: String,
  val club: String,
  val privateKey: ByteArray,
  val publicKey: ByteArray,
  val auth: ByteArray,
)

/**
 * Schlüssel je Verein in einer Datei, verschlüsselt mit einem Schlüssel aus dem Android Keystore. Die Datei liegt
 * außerhalb des Backups: Auf einem neuen Gerät fehlte der Keystore-Schlüssel dazu. Unlesbares gilt als nicht
 * vorhanden, dann meldet die App das Gerät beim nächsten Start neu an (`native-push.ts`).
 */
class PushStore(private val context: Context) {
  private val file get() = AtomicFile(File(context.noBackupFilesDir, "cf-push.bin"))

  /** Je Verein gilt genau ein Endpunkt; ein neuer löst den alten ab. */
  fun save(record: PushRecord) = synchronized(LOCK) {
    write(read().filter { it.host != record.host } + record)
  }

  fun find(endpointId: String): PushRecord? = records().firstOrNull { it.endpointId == endpointId }

  fun records(): List<PushRecord> = synchronized(LOCK) { read() }

  fun setClub(host: String, club: String) = synchronized(LOCK) {
    val old = read()
    if (old.any { it.host == host && it.club != club }) {
      write(old.map { if (it.host == host) PushRecord(it.endpointId, host, club, it.privateKey, it.publicKey, it.auth) else it })
    }
  }

  fun removeHost(host: String) = synchronized(LOCK) {
    val old = read()
    if (old.any { it.host == host }) write(old.filter { it.host != host })
  }

  private fun read(): List<PushRecord> {
    if (!file.baseFile.exists()) return emptyList()
    return try {
      val raw = file.readFully()
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, raw, 0, IV))
      val list = JSONArray(cipher.doFinal(raw, IV, raw.size - IV).decodeToString())
      List(list.length()) { i ->
        val o = list.getJSONObject(i)
        PushRecord(
          o.getString("e"), o.getString("h"), o.getString("c"),
          Base64Url.decode(o.getString("k")), Base64Url.decode(o.getString("p")), Base64Url.decode(o.getString("a")),
        )
      }
    } catch (e: Exception) {
      Log.w(TAG, "Schlüssel nicht lesbar: ${e.javaClass.simpleName}")
      emptyList()
    }
  }

  private fun write(records: List<PushRecord>) {
    val list = JSONArray()
    for (r in records) {
      list.put(
        JSONObject().put("e", r.endpointId).put("h", r.host).put("c", r.club)
          .put("k", Base64Url.encode(r.privateKey)).put("p", Base64Url.encode(r.publicKey)).put("a", Base64Url.encode(r.auth)),
      )
    }
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val sealed = cipher.iv + cipher.doFinal(list.toString().toByteArray())
    val target = file
    val out = target.startWrite()
    try {
      out.write(sealed)
      target.finishWrite(out)
    } catch (e: Exception) {
      target.failWrite(out)
      throw e
    }
  }

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
      init(
        KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .build(),
      )
      generateKey()
    }
  }

  companion object {
    private val LOCK = Any() // Dienst und App laufen im selben Prozess
    private const val TAG = "PushCrypto"
    private const val ALIAS = "cf.push"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val IV = 12
  }
}
