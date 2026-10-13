"""Zustellung: Web-Push-Abos, Mail-Zustand, Text für gebündelte Push (P7 Teil B)

- push_subscription: Browser-Abos (Web Push, VAPID) je Person. Nur eigene Zeilen lesbar und löschbar; Anlegen nur über
  `cf_push_subscribe`, weil ein Endpunkt höchstens einer Person gehört (gemeinsam genutzter Browser: das neue Konto
  übernimmt das Abo, die alte Zeile darf `cf_api` unter RLS nicht anfassen). Nicht im Sync: Endpunkt und Schlüssel
  gehören nicht auf andere Geräte.
- member_mail_state: Zähler für unzustellbare Mails (Bounce-Verarbeitung folgt später, hier nur die Spalte).
- notification_delivery.bundle_title: Titel mit Platzhalter {n} für gebündelte Push („{n} neue Nachrichten in X“).

Revision ID: 0011
"""

from alembic import op

revision = "0011"
down_revision = "0010"

OWN_ROWS = "member_id = cf_member()"

SCHEMA = """
CREATE TABLE push_subscription (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  endpoint text NOT NULL UNIQUE CHECK (endpoint ~ '^https?://' AND length(endpoint) <= 1000),
  p256dh text NOT NULL CHECK (length(p256dh) BETWEEN 80 AND 100),
  auth text NOT NULL CHECK (length(auth) BETWEEN 20 AND 30),
  user_agent text CHECK (length(user_agent) <= 300),
  device_name text CHECK (length(device_name) <= 80),
  failures integer NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON push_subscription (member_id);

CREATE TABLE member_mail_state (
  member_id uuid PRIMARY KEY REFERENCES member(id),
  bounce_count integer NOT NULL DEFAULT 0,
  last_bounce_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE notification_delivery ADD COLUMN bundle_title text;
"""

FUNCTIONS = """
CREATE FUNCTION cf_push_subscribe(p_id uuid, p_endpoint text, p_p256dh text, p_auth text, p_ua text, p_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  me uuid := cf_member();
  sid uuid;
BEGIN
  IF me IS NULL THEN
    RAISE EXCEPTION 'nicht angemeldet' USING ERRCODE = '42501';
  END IF;
  DELETE FROM push_subscription WHERE endpoint = p_endpoint AND member_id <> me;
  INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth, user_agent, device_name)
  VALUES (p_id, me, p_endpoint, p_p256dh, p_auth, p_ua, p_name)
  ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
    user_agent = excluded.user_agent, device_name = coalesce(excluded.device_name, push_subscription.device_name),
    failures = 0, updated_at = now()
  RETURNING id INTO sid;
  -- höchstens 20 Geräte je Person: die ältesten gehen zuerst
  DELETE FROM push_subscription WHERE member_id = me AND id IN (
    SELECT id FROM push_subscription WHERE member_id = me ORDER BY created_at DESC, id OFFSET 20);
  RETURN sid;
END
$$;
REVOKE ALL ON FUNCTION cf_push_subscribe(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cf_push_subscribe(uuid, text, text, text, text, text) TO cf_api;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    t = "push_subscription"
    op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY {t}_select ON {t} FOR SELECT TO cf_api USING ({OWN_ROWS})")
    op.execute(f"CREATE POLICY {t}_delete ON {t} FOR DELETE TO cf_api USING ({OWN_ROWS})")
    op.execute(f"REVOKE INSERT, UPDATE ON {t} FROM cf_api")
    t = "member_mail_state"
    # ohne Policy: für cf_api nichts sichtbar, der Worker umgeht RLS
    op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    op.execute(f"REVOKE ALL ON {t} FROM cf_api")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_push_subscribe(uuid, text, text, text, text, text)")
    op.execute("ALTER TABLE notification_delivery DROP COLUMN bundle_title")
    op.execute("DROP TABLE member_mail_state")
    op.execute("DROP TABLE push_subscription")
