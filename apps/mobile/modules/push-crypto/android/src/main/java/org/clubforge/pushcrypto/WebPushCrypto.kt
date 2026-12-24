package org.clubforge.pushcrypto

import java.math.BigInteger
import java.nio.ByteBuffer
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECFieldFp
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

class PushCryptoException(message: String, cause: Throwable? = null) : Exception(message, cause)

/**
 * Entschlüsselung von Web Push (RFC 8291, `aes128gcm` nach RFC 8188) wie `apps/desktop/src-tauri/src/ece.rs`.
 * Der Schlüssel liegt in Software: ECDH im Android Keystore gibt es erst ab API 31, die App läuft ab API 29. `PushStore`
 * verschlüsselt ihn mit einem Schlüssel aus dem Keystore.
 */
object WebPushCrypto {
  class Keys(val privateKey: ByteArray, val publicKey: ByteArray, val auth: ByteArray)

  private const val TAG = 16
  private const val HEADER = 16 + 4 + 1

  private val curve: ECParameterSpec by lazy {
    AlgorithmParameters.getInstance("EC").run {
      init(ECGenParameterSpec("secp256r1"))
      getParameterSpec(ECParameterSpec::class.java)
    }
  }

  fun generateKeys(): Keys {
    val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    val point = (pair.public as ECPublicKey).w
    return Keys(
      fixed((pair.private as ECPrivateKey).s),
      byteArrayOf(4) + fixed(point.affineX) + fixed(point.affineY),
      ByteArray(16).also { SecureRandom().nextBytes(it) },
    )
  }

  fun decrypt(privateKey: ByteArray, publicKey: ByteArray, auth: ByteArray, body: ByteArray): ByteArray {
    if (body.size < HEADER) throw PushCryptoException("header")
    val salt = body.copyOfRange(0, 16)
    val recordSize = ByteBuffer.wrap(body, 16, 4).int.toLong() and 0xffffffffL
    val start = HEADER + (body[20].toInt() and 0xff)
    // Kleinste erlaubte Satzgröße: ein Byte Trenner plus Tag (RFC 8188 § 2)
    if (recordSize <= TAG || body.size < start) throw PushCryptoException("header")
    if (body.size == start) throw PushCryptoException("empty")
    val sender = body.copyOfRange(HEADER, start)
    try {
      // RFC 8291 § 3.4: Auth-Secret und ECDH zum IKM verbinden, dann RFC 8188 mit dem Salt
      val ikm = hkdf(auth, ecdh(privateKey, sender), "WebPush: info\u0000".toByteArray() + publicKey + sender, 32)
      val key = SecretKeySpec(hkdf(salt, ikm, "Content-Encoding: aes128gcm\u0000".toByteArray(), 16), "AES")
      val nonce = hkdf(salt, ikm, "Content-Encoding: nonce\u0000".toByteArray(), 12)
      var out = ByteArray(0)
      var offset = start
      var sequence = 0L
      while (offset < body.size) {
        val end = minOf(offset + recordSize, body.size.toLong()).toInt()
        val iv = nonce.copyOf()
        for (i in 0 until 8) iv[4 + i] = (iv[4 + i].toInt() xor (sequence ushr (8 * (7 - i))).toInt()).toByte()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(8 * TAG, iv))
        val plain = cipher.doFinal(body, offset, end - offset)
        // Hinter dem Trennbyte (2 = letzter Satz, sonst 1) stehen nur Nullen
        val delimiter = plain.indexOfLast { it.toInt() != 0 }
        if (delimiter < 0 || plain[delimiter].toInt() != (if (end == body.size) 2 else 1)) throw PushCryptoException("padding")
        out += plain.copyOfRange(0, delimiter)
        offset = end
        sequence++
      }
      return out
    } catch (e: GeneralSecurityException) {
      throw PushCryptoException("decrypt", e)
    }
  }

  private fun ecdh(privateKey: ByteArray, peer: ByteArray): ByteArray {
    if (peer.size != 65 || peer[0].toInt() != 4) throw PushCryptoException("key")
    val x = BigInteger(1, peer.copyOfRange(1, 33))
    val y = BigInteger(1, peer.copyOfRange(33, 65))
    // Nicht jeder JCA-Anbieter prüft das; ein Punkt neben der Kurve könnte den privaten Schlüssel verraten
    val p = (curve.curve.field as ECFieldFp).p
    val right = x.modPow(BigInteger.valueOf(3), p).add(curve.curve.a.multiply(x)).add(curve.curve.b).mod(p)
    if (x >= p || y >= p || y.multiply(y).mod(p) != right) throw PushCryptoException("key")
    val factory = KeyFactory.getInstance("EC")
    return KeyAgreement.getInstance("ECDH").run {
      init(factory.generatePrivate(ECPrivateKeySpec(BigInteger(1, privateKey), curve)))
      doPhase(factory.generatePublic(ECPublicKeySpec(ECPoint(x, y), curve)), true)
      generateSecret()
    }
  }

  /** HKDF-SHA-256 (RFC 5869) für höchstens 32 Byte, also einen Block. */
  private fun hkdf(salt: ByteArray, ikm: ByteArray, info: ByteArray, length: Int): ByteArray {
    fun hmac(key: ByteArray, data: ByteArray) =
      Mac.getInstance("HmacSHA256").run {
        init(SecretKeySpec(key, "HmacSHA256"))
        doFinal(data)
      }
    return hmac(hmac(salt, ikm), info + 1).copyOf(length)
  }

  /** Genau 32 Byte, ohne Vorzeichenbyte und mit führenden Nullen. */
  private fun fixed(n: BigInteger): ByteArray {
    val raw = n.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else it }
    return ByteArray(32 - raw.size) + raw
  }
}

object Base64Url {
  fun encode(data: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(data)

  fun decode(text: String): ByteArray = Base64.getUrlDecoder().decode(text.trimEnd('='))
}
