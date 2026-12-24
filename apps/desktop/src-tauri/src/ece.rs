//! Entschlüsselung von Web-Push-Nachrichten (RFC 8291 mit `aes128gcm` nach RFC 8188).
//!
//! Eigene Umsetzung mit RustCrypto statt Crate `ece`: dessen Standard-Backend braucht OpenSSL, das auf dem
//! Windows-Builder zusätzlich mitgebaut werden müsste. Der Umfang ist klein und über den Testvektor aus
//! RFC 8291 Anhang A abgesichert.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use hkdf::Hkdf;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use rand_core::{OsRng, RngCore};
use sha2::Sha256;

const TAG_LEN: usize = 16;
const HEADER_MIN: usize = 16 + 4 + 1;

/// Schlüssel eines Endpunkts: privater P-256-Schlüssel (32 Byte), öffentlicher unkomprimiert (65 Byte), Auth-Secret.
pub struct Keys {
    pub private: [u8; 32],
    pub public: [u8; 65],
    pub auth: [u8; 16],
}

pub fn generate() -> Keys {
    let secret = SecretKey::random(&mut OsRng);
    let mut auth = [0u8; 16];
    OsRng.fill_bytes(&mut auth);
    let mut public = [0u8; 65];
    public.copy_from_slice(secret.public_key().to_encoded_point(false).as_bytes());
    Keys {
        private: secret.to_bytes().into(),
        public,
        auth,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Header,
    Key,
    Decrypt,
    Padding,
}

fn expand<const N: usize>(prk: &Hkdf<Sha256>, info: &[&[u8]]) -> [u8; N] {
    let mut out = [0u8; N];
    prk.expand_multi_info(info, &mut out)
        .expect("Länge passt immer zu SHA-256");
    out
}

/// Schlüssel und Nonce nach RFC 8291 § 3.4: erst Auth-Secret und ECDH zum IKM verbinden, dann RFC 8188 mit dem Salt.
/// `own` ist der eigene Schlüssel, `peer` der der Gegenseite; `sender` sagt, auf welcher Seite `own` steht.
fn derive(
    own: &SecretKey,
    peer: &PublicKey,
    sender: bool,
    auth: &[u8],
    salt: &[u8],
) -> ([u8; 16], [u8; 12]) {
    let own_public = own.public_key().to_encoded_point(false);
    let peer_public = peer.to_encoded_point(false);
    let (ua_public, as_public) = if sender {
        (&peer_public, &own_public)
    } else {
        (&own_public, &peer_public)
    };
    let ecdh = p256::ecdh::diffie_hellman(own.to_nonzero_scalar(), peer.as_affine());
    let prk_key = Hkdf::<Sha256>::new(Some(auth), ecdh.raw_secret_bytes());
    let ikm: [u8; 32] = expand(
        &prk_key,
        &[
            b"WebPush: info\0",
            ua_public.as_bytes(),
            as_public.as_bytes(),
        ],
    );
    let prk = Hkdf::<Sha256>::new(Some(salt), &ikm);
    (
        expand(&prk, &[b"Content-Encoding: aes128gcm\0"]),
        expand(&prk, &[b"Content-Encoding: nonce\0"]),
    )
}

/// Gegenstück für Tests: verschlüsselt in einem Satz wie pywebpush.
#[cfg(test)]
pub fn encrypt(
    ua_public: &[u8],
    auth: &[u8],
    plain: &[u8],
    salt: [u8; 16],
    sender: &SecretKey,
) -> Vec<u8> {
    let ua = PublicKey::from_sec1_bytes(ua_public).unwrap();
    let (cek, nonce) = derive(sender, &ua, true, auth, &salt);
    let mut padded = plain.to_vec();
    padded.push(2);
    let ct = Aes128Gcm::new_from_slice(&cek)
        .unwrap()
        .encrypt(&Nonce::from(nonce), padded.as_slice())
        .unwrap();
    let mut out = salt.to_vec();
    out.extend_from_slice(&4096u32.to_be_bytes());
    out.push(65);
    out.extend_from_slice(sender.public_key().to_encoded_point(false).as_bytes());
    out.extend_from_slice(&ct);
    out
}

/// Entschlüsselt einen `aes128gcm`-Inhalt für den Empfänger mit `private` und `auth`.
pub fn decrypt(private: &[u8], auth: &[u8], body: &[u8]) -> Result<Vec<u8>, Error> {
    if body.len() < HEADER_MIN {
        return Err(Error::Header);
    }
    let salt = &body[..16];
    let rs = u32::from_be_bytes(body[16..20].try_into().unwrap()) as usize;
    let idlen = body[20] as usize;
    // Kleinste erlaubte Satzgröße: ein Byte Trenner plus Tag (RFC 8188 § 2)
    if rs <= TAG_LEN || body.len() < HEADER_MIN + idlen {
        return Err(Error::Header);
    }
    let sender = PublicKey::from_sec1_bytes(&body[HEADER_MIN..HEADER_MIN + idlen])
        .map_err(|_| Error::Key)?;
    let content = &body[HEADER_MIN + idlen..];

    let secret = SecretKey::from_slice(private).map_err(|_| Error::Key)?;
    let (cek, nonce) = derive(&secret, &sender, false, auth, salt);
    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|_| Error::Key)?;

    let records: Vec<&[u8]> = content.chunks(rs).collect();
    if records.is_empty() {
        return Err(Error::Decrypt);
    }
    let mut out = Vec::with_capacity(content.len());
    for (seq, record) in records.iter().enumerate() {
        let mut n = nonce;
        for (i, b) in (seq as u64).to_be_bytes().iter().enumerate() {
            n[4 + i] ^= b;
        }
        let plain = cipher
            .decrypt(&Nonce::from(n), *record)
            .map_err(|_| Error::Decrypt)?;
        let end = plain.iter().rposition(|&b| b != 0).ok_or(Error::Padding)?;
        let last = seq + 1 == records.len();
        match (plain[end], last) {
            (2, true) | (1, false) => out.extend_from_slice(&plain[..end]),
            _ => return Err(Error::Padding),
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use base64::Engine;

    fn b64(s: &str) -> Vec<u8> {
        URL_SAFE_NO_PAD.decode(s.replace([' ', '\n'], "")).unwrap()
    }

    // RFC 8291 § 5 (Zwischenwerte in Anhang A)
    const UA_PRIVATE: &str = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
    const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";
    const MESSAGE: &str = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml\
        mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT\
        pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

    #[test]
    fn rfc8291_vector() {
        let plain = decrypt(&b64(UA_PRIVATE), &b64(AUTH), &b64(MESSAGE)).unwrap();
        assert_eq!(plain, b"When I grow up, I want to be a watermelon");
    }

    /// Mit Schlüssel und Salt der Gegenseite aus RFC 8291 § 5 entsteht genau die Nachricht des RFC.
    #[test]
    fn rfc8291_encrypt() {
        let sender =
            SecretKey::from_slice(&b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let ua_public = b64(
            "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
        );
        let salt: [u8; 16] = b64("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let out = encrypt(
            &ua_public,
            &b64(AUTH),
            b"When I grow up, I want to be a watermelon",
            salt,
            &sender,
        );
        assert_eq!(out, b64(MESSAGE));
    }

    /// Mit `http_ece` (Python, wie pywebpush) und kleiner Satzgröße erzeugt: mehrere Sätze hintereinander.
    #[test]
    fn http_ece_multi_record() {
        let body = "jvGqnDnR7AgdlklKBaHHawAAAChBBP5G8Td3EwapBpBszLaAHwVtq1-fHyID2nhJhWniIY_1xo_gnpZP5jx8kWFFrHjbe5tY\
            PnjYvlfBMyvacdCbDGkEOwpEZgQ4jzJWpO6FrLsd9_sirxXmSsghADlZV_ig-W2GqMCLLF2O-UJQvoePC_G_IfB71iv0Te672EsS\
            WOvOw1kKXw-yEejXCjFSbBszSXs9ZrSy8gCW1e_NNUbDHVnuj3eiqZBWS6S0X_oGQTYvLf7erhyCNGSxejAWKkMinTnIltXnEQcA\
            mseE5LI0ulysbcF9jHerj40nOUW5OgRdaKbUBM523XmMk5TvGWiz9t__nT93a7Wk1vsVJA";
        let plain = decrypt(
            &b64("Y6xS0RNCybGNEx5DX6X4ZLlPNSRrGuvQXubIuRdLXHg"),
            &b64("aidKz5xv--wyT5G3ZgCYCg"),
            &b64(body),
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(plain).unwrap(),
            r#"{"title": "Neue Nachricht", "body": "Training f\u00e4llt aus \u2013 Halle gesperrt", "url": "/chats/1"}"#
        );
    }

    #[test]
    fn wrong_auth_fails() {
        let mut auth = b64(AUTH);
        auth[0] ^= 1;
        assert_eq!(
            decrypt(&b64(UA_PRIVATE), &auth, &b64(MESSAGE)),
            Err(Error::Decrypt)
        );
    }

    #[test]
    fn truncated_fails() {
        let msg = b64(MESSAGE);
        assert_eq!(
            decrypt(&b64(UA_PRIVATE), &b64(AUTH), &msg[..20]),
            Err(Error::Header)
        );
        assert!(decrypt(&b64(UA_PRIVATE), &b64(AUTH), &msg[..msg.len() - 1]).is_err());
    }

    /// Dieselben Fälle wie in der Handy-App (Swift und Kotlin, `apps/mobile/modules/push-crypto`).
    #[test]
    fn shared_vectors() {
        let raw = include_str!("../../../mobile/modules/push-crypto/vectors.json");
        let root: serde_json::Value = serde_json::from_str(raw).unwrap();
        let cases = root["decrypt"].as_array().unwrap();
        assert!(cases.len() > 10);
        for v in cases {
            let get = |k: &str| b64(v[k].as_str().unwrap());
            let result = decrypt(&get("private_key"), &get("auth"), &get("body"));
            match v["plain"].as_str() {
                Some(plain) => assert_eq!(result.unwrap(), plain.as_bytes(), "{}", v["name"]),
                None => assert!(result.is_err(), "{}", v["name"]),
            }
        }
    }

    #[test]
    fn generated_keys_are_valid() {
        let k = generate();
        assert_eq!(k.public[0], 4);
        let secret = SecretKey::from_slice(&k.private).unwrap();
        assert_eq!(
            secret.public_key().to_encoded_point(false).as_bytes(),
            &k.public[..]
        );
    }
}
