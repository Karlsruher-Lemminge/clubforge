"""Ed25519-Signaturen prüfen (RFC 8032), nur mit der Python-Standardbibliothek.

Nur prüfen, nie signieren: Hier gibt es kein Geheimnis, deshalb stört es nicht, dass die Rechenzeit von den Werten
abhängt. Eine Prüfung dauert einige Millisekunden. Wer Pakete installieren darf, nimmt besser `cryptography`."""

import hashlib

P = 2**255 - 19
L = 2**252 + 27742317777372353535851937790883648493  # Ordnung des Basispunkts
D = -121665 * pow(121666, -1, P) % P
ROOT = pow(2, (P - 1) // 4, P)  # Wurzel aus -1

# Punkte in erweiterten Koordinaten (X, Y, Z, T) mit x = X/Z, y = Y/Z, x·y = T/Z


def _add(p, q):
    a, b = (p[1] - p[0]) * (q[1] - q[0]) % P, (p[1] + p[0]) * (q[1] + q[0]) % P
    c, d = 2 * p[3] * q[3] * D % P, 2 * p[2] * q[2] % P
    e, f, g, h = b - a, d - c, d + c, b + a
    return e * f % P, g * h % P, f * g % P, e * h % P


def _times(n, p):
    out = (0, 1, 1, 0)
    while n:
        if n & 1:
            out = _add(out, p)
        p = _add(p, p)
        n >>= 1
    return out


def _point(raw: bytes):
    """32 Bytes → Punkt; ValueError, wenn sie keinen Punkt der Kurve darstellen"""
    n = int.from_bytes(raw, "little")
    y, sign = n & (2**255 - 1), n >> 255
    if len(raw) != 32 or y >= P:
        raise ValueError("kein Punkt")
    square = (y * y - 1) * pow(D * y * y + 1, -1, P) % P
    x = pow(square, (P + 3) // 8, P)
    if (x * x - square) % P:
        x = x * ROOT % P
    if (x * x - square) % P or (x == 0 and sign):
        raise ValueError("kein Punkt")
    if x & 1 != sign:
        x = P - x
    return x, y, 1, x * y % P


BASE = _point((4 * pow(5, -1, P) % P).to_bytes(32, "little"))


def verify(key: bytes, message: bytes, signature: bytes) -> bool:
    """Stimmt die Signatur (64 Bytes) zu diesem öffentlichen Schlüssel (32 Bytes)?"""
    if len(signature) != 64:
        return False
    s = int.from_bytes(signature[32:], "little")
    if s >= L:
        return False
    try:
        a, r = _point(key), _point(signature[:32])
    except ValueError:
        return False
    k = int.from_bytes(hashlib.sha512(signature[:32] + key + message).digest(), "little") % L
    left, right = _times(s, BASE), _add(r, _times(k, a))
    return (left[0] * right[2] - right[0] * left[2]) % P == 0 and (left[1] * right[2] - right[1] * left[2]) % P == 0
