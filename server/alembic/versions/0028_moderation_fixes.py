"""Nacharbeiten aus dem Review der Moderation (0021) und von Wartung/Gästen (0020).

- H1: Wer gemeldet wurde, prüft die Meldung nie, auch nicht als später ernannte:r Rudel-Admin oder als Vereins-Admin.
  `cf_reviews` bekommt den Autor als dritten Parameter; Policies von `report` und die Prüf- und Entscheidungsfunktionen
  nutzen ihn, auch die für Anhänge (0022); `cf_moderate_profile` behält das Entfernen des Profilbilds aus 0022.
- M4: Eine entfernte Neuigkeit merkt sich das in `news_post.moderated_at`. Sie bleibt der verfassenden Person als
  Entwurf, lässt sich aber nur noch löschen; `cf_reported_news` liefert sie nicht mehr (die Prüfansicht zeigt den
  Snapshot).
- M5: Die Prüfansicht einer Profilmeldung liest „Über mich“ über `cf_reported_profile`, auch mit Freigabe „nur meine
  Rudel“ und ohne gemeinsames Rudel.
- G6: `cf_report_scope` legt den Bereich einer Meldung fest; ein Rudel ohne aktive Admins (außer der gemeldeten Person)
  gibt sie an die Vereins-Admins.
- G8: SECURITY-DEFINER-Funktionen aus 0020/0021 (und die neuen hier) führt nur die Rolle aus, die sie braucht.
  `cf_occurrence_counts` zählt nur für sichtbare Termine. `cf_promote_waitlist` mit capacity NULL heißt „unbegrenzt“
  (Kommentar an der Funktion). `cf_is_club_admin` und ihr Doppel `cf_i_am_club_admin` (0009) bleiben beide, viele
  Policies nutzen sie.

Revision ID: 0028
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0028"
down_revision = "0027"


def _old(filename: str, names: tuple[str, ...]) -> str:
    """Funktionsstände aus einer älteren Migration (für den Downgrade); nutzt `_functions_of` aus 0021."""
    spec = importlib.util.spec_from_file_location("m0021", Path(__file__).parent / "0021_moderation.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod._functions_of(filename, names)


def _old_profile() -> str:
    """cf_moderate_profile aus 0022 (mit Profilbild) für den Downgrade."""
    spec = importlib.util.spec_from_file_location("m0022", Path(__file__).parent / "0022_attachments.py")
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod.PROFILE


REVIEWS = """
-- Darf die handelnde Person diese Meldung prüfen? Vereins-Admins alle, Rudel-Admins die ihres Rudels (F-CHAT-08 AK4,
-- F-ADM-06), nie die gemeldete Person selbst (H1). Gleiche Regel wie authz.Visibility.reviews.
CREATE FUNCTION cf_reviews(p_scope text, p_rudel uuid, p_author uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT p_author IS DISTINCT FROM cf_member() AND (cf_i_am_club_admin() OR (p_scope = 'rudel' AND EXISTS (
    SELECT 1 FROM rudel_membership WHERE rudel_id = p_rudel AND member_id = cf_member() AND role = 'admin')))
$$;

CREATE OR REPLACE FUNCTION cf_reported_message(p_report uuid)
RETURNS TABLE (id uuid, conversation_id uuid, author_id uuid, body text, deleted_body text, created_at timestamptz,
               edited_at timestamptz, deleted_at timestamptz, moderation_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT m.id, m.conversation_id, m.author_id, m.body, m.deleted_body, m.created_at, m.edited_at, m.deleted_at,
         m.moderation_state
  FROM report r JOIN message m ON m.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'message' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
$$;

CREATE OR REPLACE FUNCTION cf_moderate_message(p_report uuid, p_action text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'message' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id);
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

CREATE OR REPLACE FUNCTION cf_reported_news(p_report uuid)
RETURNS TABLE (id uuid, title text, body text, published boolean, edited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT n.id, n.title, n.body, n.published, n.edited_at FROM report r JOIN news_post n ON n.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'news_post' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
    AND n.moderated_at IS NULL
$$;

CREATE OR REPLACE FUNCTION cf_moderate_news(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'news_post' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  UPDATE news_post SET published = false, published_at = NULL, publish_at = NULL, pinned_until = NULL,
                       important = false, body = '', edited_at = now(), moderated_at = now(), updated_at = now()
  WHERE id = t;
  RETURN FOUND;
END
$$;

CREATE OR REPLACE FUNCTION cf_moderate_profile(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid; about boolean; photo boolean;
BEGIN
  SELECT r.target_id INTO t FROM report r
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  DELETE FROM member_profile_field WHERE member_id = t AND field = 'about';
  about := FOUND;
  photo := EXISTS (SELECT 1 FROM attachment WHERE owner_type = 'member' AND owner_id = t);
  PERFORM cf_drop_attachments('member', ARRAY[t], interval '0');
  RETURN about OR photo;
END
$$;

CREATE OR REPLACE FUNCTION cf_reported_attachments(p_report uuid)
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name
  FROM report r JOIN attachment a
    ON (r.target_type = 'attachment' AND a.id = r.target_id)
    OR (r.target_type IN ('message', 'news_post') AND a.owner_type = r.target_type AND a.owner_id = r.target_id)
  WHERE r.id = p_report AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
  ORDER BY a.sort, a.id
$$;

CREATE OR REPLACE FUNCTION cf_moderate_attachment(p_report uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t uuid;
BEGIN
  SELECT a.id INTO t FROM report r JOIN attachment a ON a.id = r.target_id
  WHERE r.id = p_report AND r.target_type = 'attachment' AND cf_reviews(r.scope, r.rudel_id, r.target_author_id);
  IF t IS NULL THEN
    RETURN false;
  END IF;
  PERFORM cf_remove_attachment(t);
  RETURN true;
END
$$;
"""

PROFILE = """
-- Aktueller Text „Über mich“ einer gemeldeten Person für die prüfende (M5); nur, was Mitglieder überhaupt sehen können
CREATE FUNCTION cf_reported_profile(p_report uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT f.value FROM report r JOIN member_profile_field f ON f.member_id = r.target_id AND f.field = 'about'
  WHERE r.id = p_report AND r.target_type = 'member_profile' AND f.visibility <> 'nobody'
    AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
$$;
"""

SCOPE = """
-- Bereich einer Meldung (F-CHAT-08 AK4, H1, G6); DEFINER, weil die meldende Person Admins und Status nicht sieht.
-- Ist die gemeldete Person Rudel-Admin, prüfen die Vereins-Admins, außer sie ist selbst die einzige; hat das Rudel
-- sonst keine aktiven Admins, ebenfalls die Vereins-Admins.
CREATE FUNCTION cf_report_scope(p_author uuid, p_rudel uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT CASE
    WHEN p_rudel IS NULL THEN 'club'
    WHEN cf_is_rudel_admin(p_author, p_rudel)
         AND EXISTS (SELECT 1 FROM member WHERE is_club_admin AND status = 'active' AND id <> p_author) THEN 'club'
    WHEN NOT EXISTS (SELECT 1 FROM rudel_membership rm JOIN member m ON m.id = rm.member_id
                     WHERE rm.rudel_id = p_rudel AND rm.role = 'admin' AND m.status = 'active'
                       AND m.id IS DISTINCT FROM p_author) THEN 'club'
    ELSE 'rudel'
  END
$$;
"""

COUNTS = """
-- Belegung eines Termins über alle Zusagen (0020). Für die API (cf_api) nur Termine, die die handelnde Person sieht
-- (wie die RLS von occurrence), sonst überall 0; der Worker (BYPASSRLS, ohne Person) zählt alle, z. B. bei der
-- Anonymisierung und der Aufbewahrung der Zusagen
CREATE OR REPLACE FUNCTION cf_occurrence_counts(o uuid, OUT going int, OUT maybe int, OUT declined int,
                                                OUT waitlist int, OUT guests int, OUT max_waitlist_pos int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  WITH v AS (SELECT session_user <> 'cf_api' OR o = ANY (ARRAY(SELECT cf_visible_occurrence_ids())) AS ok)
  SELECT count(*) FILTER (WHERE c.status = 'going')::int, count(*) FILTER (WHERE c.status = 'maybe')::int,
         count(*) FILTER (WHERE c.status = 'declined')::int, count(*) FILTER (WHERE c.status = 'waitlist')::int,
         coalesce((SELECT count(*) FROM commitment_guest g JOIN commitment x ON x.id = g.commitment_id
                   WHERE x.occurrence_id = o AND x.status = 'going' AND (SELECT ok FROM v)), 0)::int,
         coalesce(max(c.waitlist_pos), 0)::int
  FROM commitment c WHERE c.occurrence_id = o AND (SELECT ok FROM v)
$$;

COMMENT ON FUNCTION cf_promote_waitlist(uuid, int, boolean) IS
  'capacity NULL = Termin ohne Limit: alle Wartenden rücken nach (z. B. wenn Verantwortliche das Limit aufheben)';
"""

# G8: wer welche DEFINER-Funktion ausführt (Besitzer immer; Trigger-Funktionen und cf_is_rudel_admin nur intern)
GRANTS = {
    # auch Jobs im Worker: Zusagen (Anonymisierung nach Austritt: Nachrücken und Zählen), Audit (Neuindizierung der
    # Suche, Anonymisierung)
    "cf_api, cf_worker": ["cf_occurrence_counts(uuid)", "cf_promote_waitlist(uuid, int, boolean)",
                          "cf_audit(uuid, uuid, text, text, uuid, uuid, jsonb, jsonb, text)"],
    "cf_api": ["cf_reviews(text, uuid, uuid)",
               "cf_report_threshold(text, uuid, integer)", "cf_reported_message(uuid)",
               "cf_moderate_message(uuid, text)", "cf_reported_news(uuid)", "cf_moderate_news(uuid)",
               "cf_moderate_profile(uuid)", "cf_reported_profile(uuid)", "cf_report_scope(uuid, uuid)",
               "cf_set_app_access(uuid, boolean, text)", "cf_is_club_admin()"],
    "cf_worker": ["cf_before_message_expiry(uuid[])"],
    None: ["cf_trg_commitment_guest_insert()", "cf_trg_commitment_guests()", "cf_is_rudel_admin(uuid, uuid)"],
}


REPORT_POLICIES = """
DROP POLICY report_select ON report;
DROP POLICY report_update ON report;
CREATE POLICY report_select ON report FOR SELECT TO cf_api
  USING (reporter_id = cf_member() OR cf_reviews(scope, rudel_id, {author}));
CREATE POLICY report_update ON report FOR UPDATE TO cf_api USING (cf_reviews(scope, rudel_id, {author}))
  WITH CHECK (true);
"""

OLD_REVIEWS = """
CREATE FUNCTION cf_reviews(p_scope text, p_rudel uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_i_am_club_admin() OR (p_scope = 'rudel' AND EXISTS (
    SELECT 1 FROM rudel_membership WHERE rudel_id = p_rudel AND member_id = cf_member() AND role = 'admin'))
$$;
"""

NEW_FUNCTIONS = ("cf_reviews", "cf_reported_profile", "cf_report_scope")  # entfallen im Downgrade
H1_FUNCTIONS = ("cf_reported_message", "cf_moderate_message", "cf_reported_news", "cf_moderate_news")


def upgrade() -> None:
    op.execute("ALTER TABLE news_post ADD COLUMN moderated_at timestamptz")
    op.execute(REVIEWS)
    op.execute(REPORT_POLICIES.format(author="target_author_id"))
    op.execute("DROP FUNCTION cf_reviews(text, uuid)")
    op.execute(PROFILE)
    op.execute(SCOPE)
    op.execute(COUNTS)
    for role, fns in GRANTS.items():
        for fn in fns:
            # PUBLIC (Standard von Postgres) und cf_api/cf_worker (Default Privileges, deploy/postgres/initdb)
            op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
            if role:
                op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO {role}")


def downgrade() -> None:
    for fn in [f for fns in GRANTS.values() for f in fns if f.split("(")[0] not in NEW_FUNCTIONS]:
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO PUBLIC, cf_api, cf_worker")
    op.execute(_old("0020_maintenance_guests.py", ("cf_occurrence_counts",)))
    op.execute("COMMENT ON FUNCTION cf_promote_waitlist(uuid, int, boolean) IS NULL")
    op.execute("DROP FUNCTION cf_reported_profile(uuid)")
    op.execute("DROP FUNCTION cf_report_scope(uuid, uuid)")
    op.execute(OLD_REVIEWS)
    op.execute(_old("0021_moderation.py", H1_FUNCTIONS))
    op.execute(_old("0022_attachments.py", ("cf_reported_attachments", "cf_moderate_attachment")))
    op.execute(_old_profile())
    op.execute(REPORT_POLICIES.replace(", {author}", ""))
    op.execute("DROP FUNCTION cf_reviews(text, uuid, uuid)")
    op.execute("ALTER TABLE news_post DROP COLUMN moderated_at")
