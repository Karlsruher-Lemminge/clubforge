"""Lesebestätigung mit Namen (SPEC.md F-CHAT-04 AK3 bis AK6).

Der Lesestand anderer steht weiter in keinem Sync Stream und in keiner Antwort der API. Heraus kommt er nur über
`cf_message_readers`, für eigene Nachrichten und nur mit Personen, die ihre Lesebestätigung eingeschaltet haben.
Schalter und Zeitpunkte wertet die Datenbank aus, nicht die App.

- read_receipt: Schalter je Person, keine Zeile = an. `since`: Einschalten wirkt nicht auf ältere Nachrichten, in
  beiden Richtungen. So lohnt es auch nicht, zum Nachsehen kurz einzuschalten.
- read_receipt_start: ab wann im Verein (diese Migration, danach jedes Wiedereinschalten per Trigger).

Revision ID: 0092
"""

from alembic import op

revision = "0092"
down_revision = "0091"


def upgrade() -> None:
    op.execute("""
CREATE TABLE read_receipt (
  member_id uuid PRIMARY KEY REFERENCES member(id),
  enabled boolean NOT NULL,
  since timestamptz,
  CHECK (NOT enabled OR since IS NOT NULL)
);
REVOKE ALL ON read_receipt FROM PUBLIC, cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE ON read_receipt TO cf_api;
GRANT SELECT, DELETE ON read_receipt TO cf_worker;
ALTER TABLE read_receipt ENABLE ROW LEVEL SECURITY;
CREATE POLICY read_receipt_own ON read_receipt TO cf_api
  USING (member_id = cf_member()) WITH CHECK (member_id = cf_member());

CREATE TABLE read_receipt_start (
  one boolean PRIMARY KEY DEFAULT true CHECK (one),
  at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO read_receipt_start DEFAULT VALUES;
REVOKE ALL ON read_receipt_start FROM PUBLIC, cf_api, cf_worker;
ALTER TABLE read_receipt_start ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION cf_trg_read_receipt_start() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.key = 'read_receipts' AND OLD.value->>'enabled' = 'false'
     AND (TG_OP = 'DELETE' OR NEW.value->>'enabled' IS DISTINCT FROM 'false') THEN
    UPDATE read_receipt_start SET at = now();
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER read_receipt_start AFTER UPDATE OR DELETE ON club_setting
  FOR EACH ROW EXECUTE FUNCTION cf_trg_read_receipt_start();

-- Ab wann die Lesebestätigung einer Person gilt; NULL: im Verein oder bei ihr aus
CREATE FUNCTION cf_receipts_from(m uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT CASE WHEN m IS NULL OR r.enabled IS FALSE
                OR (SELECT value->>'enabled' FROM club_setting WHERE key = 'read_receipts') = 'false' THEN NULL
              ELSE greatest(s.at, r.since) END
  FROM read_receipt_start s LEFT JOIN read_receipt r ON r.member_id = m
$$;

CREATE FUNCTION cf_my_receipts_from() RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_receipts_from(cf_member()) $$;

-- Wer eine eigene Nachricht gelesen hat. Den Leserkreis und die Namen bestimmt die API unter RLS (receipts.py).
CREATE FUNCTION cf_message_readers(p_message uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cp.member_id
  FROM message x
  JOIN conversation_participant cp ON cp.conversation_id = x.conversation_id AND cp.last_read_at >= x.created_at
  JOIN member m ON m.id = cp.member_id
  WHERE x.id = p_message AND x.author_id = cf_member() AND x.deleted_at IS NULL
    AND (x.expires_at IS NULL OR x.expires_at > now())
    AND x.created_at >= cf_receipts_from(x.author_id)
    AND cp.member_id <> x.author_id AND x.created_at >= cf_receipts_from(cp.member_id)
    AND m.status = 'active' AND m.listed AND m.app_blocked_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM member_block b
                    WHERE (b.member_id = x.author_id AND b.blocked_member_id = m.id)
                       OR (b.member_id = m.id AND b.blocked_member_id = x.author_id))
$$;

REVOKE ALL ON FUNCTION cf_trg_read_receipt_start(), cf_receipts_from(uuid), cf_my_receipts_from(),
  cf_message_readers(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_my_receipts_from(), cf_message_readers(uuid) TO cf_api;
""")


def downgrade() -> None:
    op.execute("""
DROP TRIGGER read_receipt_start ON club_setting;
DROP FUNCTION cf_message_readers(uuid), cf_my_receipts_from(), cf_receipts_from(uuid), cf_trg_read_receipt_start();
DROP TABLE read_receipt_start, read_receipt;
""")
