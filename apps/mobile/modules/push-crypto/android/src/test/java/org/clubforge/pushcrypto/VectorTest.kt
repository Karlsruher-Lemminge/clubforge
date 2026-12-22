package org.clubforge.pushcrypto

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Dieselben Fälle prüfen Swift (ios/Tests) und die Desktop-App (ece.rs). */
class VectorTest {
  // Arbeitsverzeichnis der Gradle-Tests ist das Projektverzeichnis (android/)
  private val root = JSONObject(File("../vectors.json").readText())

  private fun cases(key: String) = root.getJSONArray(key).let { a -> List(a.length()) { a.getJSONObject(it) } }

  private fun JSONObject.text(key: String): String? = if (has(key)) getString(key) else null

  @Test
  fun decrypt() {
    val cases = cases("decrypt")
    assertTrue(cases.size > 10)
    for (v in cases) {
      val run = {
        WebPushCrypto.decrypt(
          Base64Url.decode(v.getString("private_key")),
          Base64Url.decode(v.getString("public_key")),
          Base64Url.decode(v.getString("auth")),
          Base64Url.decode(v.getString("body")),
        )
      }
      val plain = v.text("plain")
      if (plain != null) assertEquals(v.getString("name"), plain, run().decodeToString())
      else assertThrows(v.getString("name"), PushCryptoException::class.java) { run() }
    }
  }

  @Test
  fun messages() {
    val cases = cases("messages")
    assertTrue(cases.size > 10)
    for (v in cases) {
      val name = v.getString("name")
      val m = PushMessage.parse(v.getString("plain"), v.getString("club"), v.getString("host"), v.getBoolean("multi"))
      if (!v.has("expect")) {
        assertNull(name, m)
        continue
      }
      val expect = v.getJSONObject("expect")
      assertNotNull(name, m)
      assertEquals(name, expect.text("title"), m!!.title)
      assertEquals(name, expect.text("body"), m.body)
      assertEquals(name, expect.text("url"), m.url)
      assertEquals(name, expect.text("tag"), m.tag)
      assertEquals(name, expect.text("id"), m.id) // nur hier: auf dem iPhone ersetzt das System über `apns-collapse-id`
      assertEquals(name, if (expect.has("badge")) expect.getInt("badge") else null, m.badge)
    }
  }

  @Test
  fun generatedKeys() {
    repeat(50) { // führende Nullen des privaten Schlüssels kommen nur ab und zu vor
      val k = WebPushCrypto.generateKeys()
      assertEquals(32, k.privateKey.size)
      assertEquals(65, k.publicKey.size)
      assertEquals(4, k.publicKey[0].toInt())
      assertEquals(16, k.auth.size)
    }
  }
}
