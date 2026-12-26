"""clubforge als Anmeldedienst für andere Apps des Vereins (OpenID Connect, docs/apps, Migrationen 0070 und 0071).

- `provider.py`: Beschreibung, Schlüssel, Anmeldung, Token, Angaben, Abmeldung. Die App sieht nur clubforge, gleich wie
  sich die Person hier anmeldet.
- `clients.py`: Verwaltung › Apps und das Menü „Apps“.
- `logout.py`: Worker. Wer den Zugang verliert, fliegt auch aus der App (Back-Channel Logout).

Eine App bekommt von sich aus keinen Zugriff auf clubforge, nur die Auskunft, wer da ist. Darf sie laut Verwaltung mehr
(`api_rights`) und stimmt die Person zu, handelt sie an der persönlichen API in deren Namen, solange die Anmeldung an
der App besteht (`api.py`, Migration 0077)."""

from ..config import settings

MODULE = "apps"
BASE = "/api/v1/oidc"
CLAIMS = ("name", "email", "roles", "groups", "external_id")
SCOPE_OF = {"name": "profile", "email": "email"}  # diese Angaben gibt es nur, wenn die App danach fragt


def issuer() -> str:
    """Name des Anmeldedienstes. Steht in jedem Token: Eine Änderung hieße, alle Apps neu einzurichten."""
    return settings.public_url + BASE
