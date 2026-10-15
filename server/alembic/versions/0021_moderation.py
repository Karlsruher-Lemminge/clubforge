"""Melden, Moderation und Verhaltensregeln (SPEC.md F-CHAT-08, F-ADM-06, SPEC-v2 § 2.3, § 4.5; UMSETZUNG-B P6).

- report: eine Meldung je Person und Inhalt (ID `stable('report', target_type, target_id, reporter_id)`, damit das Gerät
  sie offline anlegen kann). Ziele stehen in `report_target_type` (Nachricht, Profil, Neuigkeit); ein neues Ziel (z. B.
  Anhang) ist eine Zeile dort plus ein Eintrag in `moderation.TARGETS`. Kommentare zu Neuigkeiten sind Nachrichten.
  Umfragen sind Nachrichten (`poll.id = message.id`) und
  werden als `message` gemeldet. `scope`/`rudel_id` legt `report.create` nach F-CHAT-08 AK4 fest; `snapshot` hält den
  Inhalt zum Zeitpunkt der Meldung (Prüfansicht, auch nach dem Löschjob, F-CHAT-09 AK6). `outcome` ist das, was die
  meldende Person erfährt (AK7); Entscheidungsdetails gehen nicht in den Sync.
- member_sanction: Verwarnung, Schreibsperre (im Rudel oder vereinsweit) und App-Sperre. Die App-Sperre steht in
  `member.app_blocked_at`/`app_blocked_reason` (nicht in `status`, das später die Mitgliederquelle pflegt) und wird
  nur über `cf_set_app_access` gesetzt; Anmeldung, Sitzungen und Sync prüfen sie.
- club_rules: eine Zeile mit Text, Kontakt und Version der Verhaltensregeln (AK10); rules_acceptance je Person und
  Version. Ohne Zeile in club_rules ist keine Bestätigung nötig (frische Instanz).
- audit_log: schlankes Protokoll (wer, was, wann, vorher, nachher), geschrieben nur über `cf_audit`; lesen dürfen
  Vereins-Admins (F-ADM-09). Moderation, Wartung und Admin-Bereich nutzen es gemeinsam.

Prüfende sehen gemeldete Inhalte, die sie sonst nicht sehen dürften (AK5, z. B. Direktnachrichten). Lesen und Entfernen
dieser Inhalte laufen deshalb über SECURITY-DEFINER-Funktionen, die selbst prüfen, ob die Person die Meldung bearbeiten
darf (`cf_reviews`); RLS auf `message` bleibt unverändert.

Ersetzt: `cf_before_message_expiry` aus 0008 (Haken für die Kopie gemeldeter Nachrichten).

Revision ID: 0021
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0021"
down_revision = "0020"

NEW_TABLES = ["report", "member_sanction", "club_rules", "rules_acceptance"]
REASONS = ["insult", "hate", "threat", "sexual", "personal_data", "spam", "other"]

SCHEMA = f"""
-- App-Sperre (AK6, F-ADM-05), unabhängig vom Mitgliedsstatus
ALTER TABLE member ADD COLUMN app_blocked_at timestamptz, ADD COLUMN app_blocked_reason text;

-- Meldeziele (F-CHAT-08 AK1); weitere Ziele mit einer Zeile hier (siehe moderation.TARGETS)
CREATE TABLE report_target_type (key text PRIMARY KEY);
INSERT INTO report_target_type (key) VALUES ('message'), ('member_profile'), ('news_post');

CREATE TABLE report (
  id uuid PRIMARY KEY,
  target_type text NOT NULL REFERENCES report_target_type(key),
  target_id uuid NOT NULL,
  target_author_id uuid REFERENCES member(id),
  conversation_id uuid,
  reporter_id uuid NOT NULL REFERENCES member(id),
  reason text NOT NULL CHECK (reason IN ({", ".join(f"'{r}'" for r in REASONS)})),
  comment text CHECK (length(comment) <= 500),
  scope text NOT NULL CHECK (scope IN ('rudel', 'club')),
  rudel_id uuid REFERENCES rudel(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'dismissed', 'actioned')),
  outcome text CHECK (outcome IN ('removed', 'violation', 'no_violation')),
  snapshot jsonb NOT NULL DEFAULT '{{}}',
  escalated_at timestamptz,
  decided_by uuid REFERENCES member(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'rudel') = (rudel_id IS NOT NULL)),
  CHECK ((status IN ('dismissed', 'actioned')) = (outcome IS NOT NULL)),
  UNIQUE (target_type, target_id, reporter_id)
);
CREATE INDEX ON report (reporter_id, created_at);
CREATE INDEX ON report (target_type, target_id);
CREATE INDEX report_open ON report (created_at) WHERE status IN ('open', 'escalated');

CREATE TABLE member_sanction (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  kind text NOT NULL CHECK (kind IN ('warning', 'mute', 'block')),
  rudel_id uuid REFERENCES rudel(id),
  until timestamptz,
  reason text NOT NULL CHECK (length(reason) BETWEEN 1 AND 300),
  report_id uuid REFERENCES report(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz,
  lifted_by uuid REFERENCES member(id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'mute') = (until IS NOT NULL)),
  CHECK (kind <> 'block' OR rudel_id IS NULL)
);
CREATE INDEX ON member_sanction (member_id) WHERE lifted_at IS NULL;

CREATE TABLE club_rules (
  id uuid PRIMARY KEY,
  version integer NOT NULL CHECK (version >= 1),
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 20000),
  contact text CHECK (length(contact) <= 300),
  updated_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX club_rules_single ON club_rules ((true));

CREATE TABLE rules_acceptance (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  rules_version integer NOT NULL,
  accepted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, rules_version)
);

CREATE TABLE audit_log (
  id uuid PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor_id uuid REFERENCES member(id),
  action text NOT NULL,
  target_type text,
  target_id uuid,
  rudel_id uuid,
  before jsonb,
  after jsonb,
  note text
);
CREATE INDEX ON audit_log (at);
CREATE INDEX ON audit_log (target_type, target_id);
"""

FUNCTIONS = """
-- Darf die handelnde Person Meldungen dieses Bereichs prüfen? Vereins-Admins alle, Rudel-Admins die ihres Rudels
-- (F-CHAT-08 AK4, F-ADM-06). Gleiche Regel wie authz.Visibility.reviews.
CREATE FUNCTION cf_reviews(p_scope text, p_rudel uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_i_am_club_admin() OR (p_scope = 'rudel' AND EXISTS (
    SELECT 1 FROM rudel_membership WHERE rudel_id = p_rudel AND member_id = cf_member() AND role = 'admin'))
$$;

-- Zuständigkeit (AK4): Meldungen gegen Rudel-Admins dieses Rudels gehen an die Vereins-Admins. DEFINER, weil die
-- meldende Person die Mitglieder eines privaten Rudels nicht unbedingt sieht.
CREATE FUNCTION cf_is_rudel_admin(m uuid, r uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = m AND rudel_id = r AND role = 'admin') $$;

-- Vorläufig zuklappen (AK8): ab `threshold` verschiedenen Personen mit offener Meldung steht die Nachricht auf
-- „Wird geprüft“. DEFINER, weil die meldende Person die Meldungen anderer nicht sieht.
CREATE FUNCTION cf_report_threshold(p_type text, p_target uuid, p_threshold integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE n integer;
BEGIN
  SELECT count(DISTINCT reporter_id) INTO n FROM report
  WHERE target_type = p_type AND target_id = p_target AND status IN ('open', 'escalated');
  IF p_type = 'message' AND p_threshold > 0 AND n >= p_threshold THEN
    UPDATE message SET moderation_state = 'under_review', updated_at = now()
    WHERE id = p_target AND moderation_state = 'none';
  END IF;
  RETURN n;
END
$$;

-- Prüfansicht (AK5): die gemeldete Nachricht im aktuellen Stand, auch ohne Leserecht auf die Unterhaltung
CREATE FUNCTION cf_reported_message(p_report uuid)
RETURNS TABLE (id uuid, conversation_id uuid, author_id uuid, body text, deleted_body text, created_at timestamptz,
               edited_at timestamptz, deleted_at timestamptz, moderation_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.id, m.conversation_id, m.author_id, m.body, m.deleted_body, m.created_at, m.edited_at, m.deleted_at,
         m.moderation_state
  FROM report r JOIN message m ON m.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'message' AND cf_reviews(r.scope, r.rudel_id)
$$;

-- Entscheidung an der Nachricht: 'remove' = Moderationslöschung (F-CHAT-03 AK6, Text bleibt 30 Tage in deleted_body),
-- 'clear' = „Wird geprüft“ zurücknehmen (verworfen). Der Inhalt ist danach leer, bevor er synchronisiert wird.
CREATE FUNCTION cf_moderate_message(p_report uuid, p_action text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'message' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  IF p_action = 'remove' THEN
    UPDATE message SET deleted_at = now(), deleted_by = cf_member(), deleted_body = body, body = '',
                       mention_ids = '[]', moderation_state = 'removed', updated_at = now()
    WHERE id = t AND deleted_at IS NULL;
  ELSIF p_action = 'clear' THEN
    UPDATE message SET moderation_state = 'none', updated_at = now() WHERE id = t AND moderation_state = 'under_review';
  END IF;
  RETURN FOUND;
END
$$;

-- Neuigkeit in der Prüfansicht, auch ohne Leserecht (Neuigkeit an ein fremdes Rudel)
CREATE FUNCTION cf_reported_news(p_report uuid)
RETURNS TABLE (id uuid, title text, body text, published boolean, edited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT n.id, n.title, n.body, n.published, n.edited_at FROM report r JOIN news_post n ON n.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'news_post' AND cf_reviews(r.scope, r.rudel_id)
$$;

-- Neuigkeit entfernen: zurückziehen (wieder ein Entwurf der verfassenden Person, damit verschwindet sie aus dem Sync
-- aller anderen samt Kommentaren) und den Text leeren; die Kopie steht in der Meldung
CREATE FUNCTION cf_moderate_news(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'news_post' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  UPDATE news_post SET published = false, published_at = NULL, publish_at = NULL, pinned_until = NULL,
                       important = false, body = '', edited_at = now(), updated_at = now()
  WHERE id = t;
  RETURN FOUND;
END
$$;

-- Profil entfernen (AK1: Foto und freie Profiltexte): der freie Text „Über mich“; ein Foto gibt es noch nicht
CREATE FUNCTION cf_moderate_profile(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND cf_reviews(r.scope, r.rudel_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM member_profile_field WHERE member_id = t AND field = 'about';
  RETURN FOUND;
END
$$;

-- App-Zugang sperren bzw. wieder freigeben (AK6, F-ADM-05; nur Vereins-Admins). Eigene Spalten statt member.status:
-- status kommt aus der Mitgliederquelle und würde eine Sperre beim nächsten Abgleich überschreiben. Gesperrt heißt:
-- keine Anmeldung, keine Sitzung, kein Sync (auth.py, sync-config.yaml); Mitglied bleibt die Person.
CREATE FUNCTION cf_set_app_access(p_member uuid, p_blocked boolean, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT cf_i_am_club_admin() OR p_member = cf_member() THEN
    RETURN false;
  END IF;
  IF p_blocked THEN
    UPDATE member SET app_blocked_at = coalesce(app_blocked_at, now()), app_blocked_reason = p_reason,
                      updated_at = now()
    WHERE id = p_member;
    UPDATE session SET revoked_at = now(), revoked_reason = 'app_blocked'
    WHERE member_id = p_member AND revoked_at IS NULL;
  ELSE
    UPDATE member SET app_blocked_at = NULL, app_blocked_reason = NULL, updated_at = now()
    WHERE id = p_member AND app_blocked_at IS NOT NULL;
  END IF;
  RETURN true;
END
$$;

-- Audit-Log (F-ADM-09): der einzige Weg hinein; die API darf die Tabelle nicht direkt schreiben
CREATE FUNCTION cf_audit(p_id uuid, p_actor uuid, p_action text, p_target_type text, p_target_id uuid, p_rudel uuid,
                         p_before jsonb, p_after jsonb, p_note text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  INSERT INTO audit_log (id, actor_id, action, target_type, target_id, rudel_id, before, after, note)
  VALUES (p_id, p_actor, p_action, p_target_type, p_target_id, p_rudel, p_before, p_after, p_note)
  ON CONFLICT (id) DO NOTHING
$$;

-- wie in 0008
-- Moderation (0021): gemeldete Nachrichten behalten in der Meldung eine Kopie des letzten Stands, bevor der Löschjob
-- sie hart löscht (F-CHAT-09 AK6). Anhänge gibt es auf main noch nicht; sie kämen hier mit in die Kopie.
CREATE OR REPLACE FUNCTION cf_before_message_expiry(ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE report r SET snapshot = r.snapshot || jsonb_build_object('body', m.body, 'edited_at', m.edited_at,
                                                                  'expired_at', now()),
                      updated_at = now()
  FROM message m WHERE r.target_type = 'message' AND r.target_id = m.id AND m.id = ANY (ids);
END
$$;
"""

REVIEW = "reporter_id = cf_member() OR cf_reviews(scope, rudel_id)"
SANCTION = "member_id = cf_member() OR cf_i_am_club_admin() OR rudel_id = ANY (ARRAY(SELECT cf_my_admin_rudel_ids()))"
SANCTION_WRITE = "cf_i_am_club_admin() OR rudel_id = ANY (ARRAY(SELECT cf_my_admin_rudel_ids()))"
OWN = "member_id = cf_member()"


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for t in [*NEW_TABLES, "audit_log"]:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    op.execute(f"""
CREATE POLICY report_select ON report FOR SELECT TO cf_api USING ({REVIEW});
CREATE POLICY report_insert ON report FOR INSERT TO cf_api WITH CHECK (reporter_id = cf_member());
CREATE POLICY report_update ON report FOR UPDATE TO cf_api USING (cf_reviews(scope, rudel_id)) WITH CHECK (true);
REVOKE DELETE ON report FROM cf_api;
CREATE POLICY member_sanction_select ON member_sanction FOR SELECT TO cf_api USING ({SANCTION});
CREATE POLICY member_sanction_insert ON member_sanction FOR INSERT TO cf_api WITH CHECK ({SANCTION_WRITE});
CREATE POLICY member_sanction_update ON member_sanction FOR UPDATE TO cf_api USING ({SANCTION_WRITE})
  WITH CHECK ({SANCTION_WRITE});
REVOKE DELETE ON member_sanction FROM cf_api;
CREATE POLICY club_rules_select ON club_rules FOR SELECT TO cf_api USING (cf_member() IS NOT NULL);
CREATE POLICY club_rules_insert ON club_rules FOR INSERT TO cf_api WITH CHECK (cf_i_am_club_admin());
CREATE POLICY club_rules_update ON club_rules FOR UPDATE TO cf_api USING (cf_i_am_club_admin())
  WITH CHECK (cf_i_am_club_admin());
REVOKE DELETE ON club_rules FROM cf_api;
CREATE POLICY rules_acceptance_select ON rules_acceptance FOR SELECT TO cf_api USING ({OWN});
CREATE POLICY rules_acceptance_insert ON rules_acceptance FOR INSERT TO cf_api WITH CHECK ({OWN});
REVOKE UPDATE, DELETE ON rules_acceptance FROM cf_api;
CREATE POLICY audit_log_select ON audit_log FOR SELECT TO cf_api USING (cf_i_am_club_admin());
REVOKE INSERT, UPDATE, DELETE ON audit_log FROM cf_api;
""")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def _functions_of(filename: str, names: tuple[str, ...]) -> str:
    """Funktionsstände aus einer älteren Migration, um sie beim Downgrade wiederherzustellen (wie 0014)."""
    spec = importlib.util.spec_from_file_location(filename, Path(__file__).parent / filename)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = []
    for stmt in mod.FUNCTIONS.split("\nCREATE "):
        body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
        if any(body.startswith(f"FUNCTION {n}(") for n in names):
            out.append("CREATE OR REPLACE " + body.split("\n-- ")[0])
    if len(out) != len(names):
        raise RuntimeError(f"Funktionen {names} nicht vollständig in {filename} gefunden")
    return "\n".join(out)


def downgrade() -> None:
    op.execute(_functions_of("0008_message_ttl.py", ("cf_before_message_expiry",)))
    op.execute("UPDATE message SET moderation_state = 'none' WHERE moderation_state = 'under_review'")
    for t in ["audit_log", "rules_acceptance", "club_rules", "member_sanction", "report", "report_target_type"]:
        op.execute(f"DROP TABLE {t}")  # entfernt die Tabellen auch aus der Publication
    op.execute("""
DROP FUNCTION cf_audit(uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text), cf_set_app_access(uuid, boolean, text),
  cf_moderate_profile(uuid), cf_moderate_news(uuid), cf_reported_news(uuid), cf_moderate_message(uuid, text),
  cf_reported_message(uuid),
  cf_report_threshold(text, uuid, integer), cf_is_rudel_admin(uuid, uuid), cf_reviews(text, uuid);
ALTER TABLE member DROP COLUMN app_blocked_reason, DROP COLUMN app_blocked_at;
""")
