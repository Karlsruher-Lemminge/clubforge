"""Nutzerinhalte: Prüfzustand für Bilder, Wortfilter, Standard-Verhaltensregeln (Entwurf 2026-12-22 § 4.3).

- `attachment.review_state` (nur Bilder): `reported` ab der ersten offenen Meldung, `pending` bis zur Freigabe
  (Vereinseinstellung `moderation.image_approval`), sonst `ok`. Gemeldet heißt: das Bild selbst, die Nachricht oder
  Neuigkeit, an der es hängt, oder das Profil, dessen Foto es ist. Den Zustand schreiben nur Trigger und
  `cf_decide_image`; cf_api hat auf der Spalte kein Schreibrecht.
- Ein Trigger auf `report` rechnet ihn bei jeder Änderung neu aus. So hebt jeder Weg, eine Meldung zu schließen
  (Entscheidung, Aufbewahrung, Löschen der meldenden Person), das Ausblenden auf, sobald keine offene mehr bleibt.
- `report.decidable`: Kann jemand außer der gemeldeten Person entscheiden? Sonst (die einzige Vereins-Admin ist selbst
  gemeldet) blendet die Meldung nichts aus, denn niemand höbe es wieder auf. Setzt der Trigger beim Melden; der Worker
  zieht nach, wenn Admins gehen oder dazukommen (`moderation.refresh_decidable`).
- Nach „kein Verstoß“ blenden erst drei weitere Personen dasselbe Bild erneut aus (`cf_image_reported`).
- Linkvorschau (0048) einer gemeldeten Nachricht: gleiche Regel wie für ihre Bilder. `message.link_preview` trägt dann
  `held`, die App zeigt die Karte nur noch der Autor:in, das Bild gibt der Server nur noch ihr heraus.
- RLS: zusätzlich zur bisherigen Regel `ok` oder selbst hochgeladen. Als RESTRICTIVE-Policy, damit die Regel des
  Besitzers (0022) an einer Stelle bleibt. Prüfende lesen wie bei Nachrichten nur über DEFINER-Funktionen. Der Sync
  liefert solche Bilder allen, die den Besitzer sehen, als Platzhalter ohne Angaben zur Datei (sync-config.yaml).
- `word_filter` (eine Zeile): eigene Wörter und abgeschaltete der Grundliste. Eigene Tabelle statt `club_setting`, weil
  dessen Werte auf jedes Gerät gehen; lesen dürfen nur Vereins-Admins, prüfen kann jeder Command über cf_word_filter().
- Regeln: nur eine Datenbank ohne Mitglieder bekommt den Standardtext. Mit Mitgliedern sperrte eine neue Zeile allen das
  Schreiben, bis sie zustimmen; dort bietet die Verwaltung ihn als Vorschlag an.

Revision ID: 0061
"""

from sqlalchemy import text

from alembic import op
from clubforge.default_rules import BODY
from clubforge.ids import stable

revision = "0061"
down_revision = "0060"

SCHEMA = """
ALTER TABLE attachment ADD COLUMN review_state text NOT NULL DEFAULT 'ok'
  CHECK (review_state IN ('ok', 'reported', 'pending') AND (kind = 'image' OR review_state = 'ok'));
CREATE INDEX attachment_pending ON attachment (created_at) WHERE review_state = 'pending';
REVOKE UPDATE ON attachment FROM cf_api;
GRANT UPDATE (size, updated_at) ON attachment TO cf_api;
CREATE POLICY attachment_review ON attachment AS RESTRICTIVE FOR SELECT TO cf_api
  USING (review_state = 'ok' OR created_by = cf_member());

ALTER TABLE report ADD COLUMN decidable boolean NOT NULL DEFAULT true;

CREATE TABLE word_filter (
  id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  extra jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(extra) = 'array'),
  disabled jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(disabled) = 'array'),
  updated_by uuid REFERENCES member(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX word_filter_single ON word_filter ((true));
ALTER TABLE word_filter ENABLE ROW LEVEL SECURITY;
CREATE POLICY word_filter_admin ON word_filter FOR ALL TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
"""

FUNCTIONS = """
CREATE FUNCTION cf_word_filter() RETURNS TABLE (enabled boolean, extra jsonb, disabled jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT w.enabled, w.extra, w.disabled FROM word_filter w $$;

-- Gibt es außer der gemeldeten Person jemanden, der die Meldung entscheiden kann? Gleiche Zuständigkeit wie cf_reviews
CREATE FUNCTION cf_report_decidable(p_scope text, p_rudel uuid, p_author uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM member m
    WHERE m.status = 'active' AND m.app_blocked_at IS NULL AND m.id IS DISTINCT FROM p_author
      AND (m.is_club_admin OR (p_scope = 'rudel' AND EXISTS (
        SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = p_rudel AND rm.member_id = m.id AND rm.role = 'admin'))))
$$;

CREATE FUNCTION cf_trg_report_decidable() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.decidable := cf_report_decidable(NEW.scope, NEW.rudel_id, NEW.target_author_id);  -- nie aus der Eingabe
  RETURN NEW;
END
$$;
CREATE TRIGGER report_decidable BEFORE INSERT ON report FOR EACH ROW EXECUTE FUNCTION cf_trg_report_decidable();

-- wie 0021, aber „Wird geprüft“ nur durch Meldungen, die jemand entscheiden kann; die Zahl bleibt die aller offenen
CREATE OR REPLACE FUNCTION cf_report_threshold(p_type text, p_target uuid, p_threshold integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer; d integer;
BEGIN
  SELECT count(DISTINCT reporter_id), count(DISTINCT reporter_id) FILTER (WHERE decidable) INTO n, d FROM report
  WHERE target_type = p_type AND target_id = p_target AND status IN ('open', 'escalated');
  IF p_type = 'message' AND p_threshold > 0 AND d >= p_threshold THEN
    UPDATE message SET moderation_state = 'under_review', updated_at = now()
    WHERE id = p_target AND moderation_state = 'none';
  END IF;
  RETURN n;
END
$$;

-- Blenden Meldungen dieses Bild aus? Es zählen offene zum Bild oder zu seinem Besitzer, die jemand entscheiden kann.
-- Vor der ersten Ablehnung („kein Verstoß“) reicht eine, auch wenn sie bei der Ablehnung einer anderen schon offen war.
-- Danach braucht es drei verschiedene Personen, und wer schon abgewiesen wurde, zählt nicht noch einmal. Ablehnungen
-- aus der Zeit vor dem Bild (altes Profilbild, später angehängt) schützen es nicht
CREATE FUNCTION cf_image_reported(a uuid, t text, o uuid, since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH hit AS (
    SELECT r.reporter_id, r.status, r.created_at, r.decided_at, r.decidable FROM report r
    WHERE (r.target_type = 'attachment' AND r.target_id = a)
       OR (r.target_type = t AND t IN ('message', 'news_post') AND r.target_id = o)
       OR (r.target_type = 'member_profile' AND t = 'member' AND r.target_id = o)),
  dismissed AS (SELECT reporter_id, decided_at FROM hit WHERE status = 'dismissed' AND decided_at >= since),
  pending AS (SELECT reporter_id, created_at FROM hit h WHERE status IN ('open', 'escalated') AND decidable
                AND NOT EXISTS (SELECT 1 FROM dismissed d WHERE d.reporter_id = h.reporter_id))
  SELECT EXISTS (SELECT 1 FROM pending p
                 WHERE NOT EXISTS (SELECT 1 FROM dismissed d WHERE d.decided_at <= p.created_at))
      OR (SELECT count(DISTINCT reporter_id) >= 3 FROM pending)
$$;

-- Zuständiges Rudel eines Anhangs, NULL = Verein (wie moderation.AttachmentTarget). Neuigkeiten über ihre Ziele statt
-- über aud_rudel, das bei Entwürfen leer ist
CREATE FUNCTION cf_image_rudel(t text, o uuid, conv uuid, club boolean, rudel jsonb) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c record;
BEGIN
  IF t = 'member' THEN
    RETURN NULL;
  ELSIF t = 'news_post' THEN
    RETURN (SELECT CASE WHEN count(*) = 1 THEN (array_agg(nr.rudel_id))[1] END
            FROM news_post_rudel nr JOIN news_post n ON n.id = nr.news_post_id
            WHERE nr.news_post_id = o AND n.audience = 'rudel');
  ELSIF t = 'message' THEN
    SELECT kind, rudel_id INTO c FROM conversation WHERE id = conv;
    IF c.kind IN ('channel', 'topic') THEN
      RETURN c.rudel_id;
    ELSIF c.kind NOT IN ('event', 'news') THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN CASE WHEN NOT club AND jsonb_array_length(rudel) = 1 THEN (rudel ->> 0)::uuid END;
END
$$;

-- Bereich der Prüfung eines Bildes, auch für den Worker (wer „Bild wartet auf Freigabe“ bekommt)
CREATE FUNCTION cf_image_scope(p_attachment uuid, OUT scope text, OUT rudel_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.scope, CASE WHEN s.scope = 'rudel' THEN s.rudel END
  FROM (SELECT x.rudel, cf_report_scope(x.created_by, x.rudel) AS scope
        FROM (SELECT a.created_by, cf_image_rudel(a.owner_type, a.owner_id, a.conversation_id, a.aud_club,
                                                  a.aud_rudel) AS rudel
              FROM attachment a WHERE a.id = p_attachment) x) s
$$;

-- Freigabe nötig? Nur mit der Vereinseinstellung, nie in Direktnachrichten und Fahrt-Chats, und nicht für Personen, die
-- in diesem Bereich selbst freigeben: Sie dürften das eigene Bild nicht freigeben, und oft gibt es nur eine
CREATE FUNCTION cf_image_needs_approval(t text, o uuid, conv uuid, club boolean, rudel jsonb, author uuid)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE r uuid;
BEGIN
  IF NOT coalesce((SELECT (value ->> 'image_approval')::boolean FROM club_setting WHERE key = 'moderation'), false)
     OR (t = 'message' AND EXISTS (SELECT 1 FROM conversation WHERE id = conv AND kind IN ('dm', 'ride')))
     OR EXISTS (SELECT 1 FROM member WHERE id = author AND is_club_admin AND status = 'active') THEN
    RETURN false;
  END IF;
  r := cf_image_rudel(t, o, conv, club, rudel);
  RETURN r IS NULL OR NOT cf_is_rudel_admin(author, r);
END
$$;

CREATE OR REPLACE FUNCTION cf_trg_attachment_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM cf_attachment_scope(NEW.owner_type, NEW.owner_id);
  NEW.conversation_id := s.s_conversation_id; NEW.rudel_id := s.s_rudel_id;
  NEW.participant_ids := s.s_participant_ids; NEW.aud_club := s.s_aud_club; NEW.aud_rudel := s.s_aud_rudel;
  NEW.aud_members := s.s_aud_members; NEW.aud_always := s.s_aud_always; NEW.in_window := s.s_in_window;
  NEW.in_window_committed := NEW.owner_type <> 'message' OR s.s_in_window;
  -- Prüfzustand (0061): nie aus der Eingabe. Ein neues Foto an einem gemeldeten Profil umgeht die Prüfung nicht
  NEW.review_state := CASE
    WHEN NEW.kind <> 'image' THEN 'ok'
    WHEN cf_image_needs_approval(NEW.owner_type, NEW.owner_id, NEW.conversation_id, NEW.aud_club, NEW.aud_rudel,
                                 NEW.created_by) THEN 'pending'
    WHEN cf_image_reported(NEW.id, NEW.owner_type, NEW.owner_id, NEW.created_at) THEN 'reported'
    ELSE 'ok' END;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_report_images() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE r report;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  UPDATE attachment a SET review_state = x.state, updated_at = now()
  FROM (SELECT i.id, CASE WHEN cf_image_reported(i.id, i.owner_type, i.owner_id, i.created_at)
                           THEN 'reported' ELSE 'ok' END AS state
        FROM attachment i
        WHERE i.kind = 'image' AND i.review_state <> 'pending'
          AND CASE r.target_type
                WHEN 'attachment' THEN i.id = r.target_id
                WHEN 'member_profile' THEN i.owner_type = 'member' AND i.owner_id = r.target_id
                ELSE i.owner_type = r.target_type AND i.owner_id = r.target_id END) x
  WHERE a.id = x.id AND a.review_state <> x.state;
  IF r.target_type = 'message' THEN  -- `held` rechnet message_link_preview_held aus
    -- Sperre: Trägt der Worker gerade die Karte ein, sieht sonst keine der beiden Transaktionen die andere
    PERFORM 1 FROM message WHERE id = r.target_id FOR UPDATE;
    UPDATE message SET link_preview = link_preview, updated_at = now()
    WHERE id = r.target_id AND link_preview->>'title' IS NOT NULL;
  END IF;
  RETURN NULL;
END
$$;

-- Läuft nach message_link_preview_clear (0048, alphabetisch). Eine Bearbeitung kann den Link geändert haben, deshalb
-- schützt „kein Verstoß“ nur die Fassung, die geprüft wurde
CREATE FUNCTION cf_trg_link_preview_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.link_preview := NEW.link_preview - 'held';
  IF cf_image_reported(NEW.id, 'message', NEW.id, coalesce(NEW.edited_at, NEW.created_at)) THEN
    NEW.link_preview := NEW.link_preview || '{"held": true}';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER message_link_preview_held BEFORE UPDATE OF link_preview ON message FOR EACH ROW
  WHEN (NEW.link_preview->>'title' IS NOT NULL) EXECUTE FUNCTION cf_trg_link_preview_held();

CREATE TRIGGER report_images AFTER INSERT OR DELETE OR UPDATE OF status, decidable ON report
  FOR EACH ROW EXECUTE FUNCTION cf_trg_report_images();

-- Darf die Datei noch ausgeliefert werden? Für /raw, das nur die Signatur kennt und keine Person. `o`: der Anhang, beim
-- Bild einer Linkvorschau die Nachricht
CREATE FUNCTION cf_file_open(f uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM attachment WHERE file_id = f AND review_state = 'ok')
      OR EXISTS (SELECT 1 FROM message WHERE id = o AND link_preview->>'image' = f::text
                   AND link_preview->>'held' IS NULL AND moderation_state = 'none')
$$;

-- Angaben zu einem ausgeblendeten Bild, das die handelnde Person per RLS nicht sieht: für das Entfernen und eine zweite
-- Meldung. Ob sie die Nachricht, Neuigkeit … dazu sieht, prüft die API unter RLS (files.held_image)
CREATE FUNCTION cf_held_image(a uuid)
RETURNS TABLE (id uuid, owner_type text, owner_id uuid, kind text, mime text, name text, created_by uuid,
               created_at timestamptz, aud_club boolean, aud_rudel jsonb, conversation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT x.id, x.owner_type, x.owner_id, x.kind, x.mime, x.name, x.created_by, x.created_at, x.aud_club, x.aud_rudel,
         x.conversation_id
  FROM attachment x WHERE x.id = a AND x.review_state <> 'ok'
$$;

-- Bilder, die auf Freigabe warten, für die, die sie prüfen (wie Meldungen: cf_reviews, nie eigene)
CREATE FUNCTION cf_pending_images()
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text, created_by uuid,
               author_name text, created_at timestamptz, conversation_id uuid, scope text, rudel_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name, a.created_by, m.display_name, a.created_at,
         a.conversation_id, s.scope, s.rudel_id
  FROM attachment a JOIN member m ON m.id = a.created_by CROSS JOIN LATERAL cf_image_scope(a.id) s
  WHERE a.review_state = 'pending' AND cf_reviews(s.scope, s.rudel_id, a.created_by)
  ORDER BY a.created_at, a.id
$$;

CREATE FUNCTION cf_decide_image(p_attachment uuid, p_approve boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE a record;
BEGIN
  SELECT x.id, x.owner_type, x.owner_id, x.created_at INTO a FROM attachment x
  WHERE x.id = p_attachment AND x.review_state = 'pending' FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM cf_pending_images() p WHERE p.id = p_attachment) THEN
    RETURN false;
  END IF;
  IF p_approve THEN  -- eine offene Meldung (z. B. der Nachricht) hält das Bild weiter zurück
    UPDATE attachment SET updated_at = now(),
      review_state = CASE WHEN cf_image_reported(a.id, a.owner_type, a.owner_id, a.created_at)
                          THEN 'reported' ELSE 'ok' END
    WHERE id = a.id;
  ELSE
    PERFORM cf_remove_attachment(a.id);
  END IF;
  RETURN true;
END
$$;

-- wie 0028, dazu das Foto eines gemeldeten Profils: Es ist ausgeblendet, Prüfende müssen es sehen
CREATE OR REPLACE FUNCTION cf_reported_attachments(p_report uuid)
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name
  FROM report r JOIN attachment a
    ON (r.target_type = 'attachment' AND a.id = r.target_id)
    OR (r.target_type IN ('message', 'news_post') AND a.owner_type = r.target_type AND a.owner_id = r.target_id)
    OR (r.target_type = 'member_profile' AND a.owner_type = 'member' AND a.owner_id = r.target_id)
  WHERE r.id = p_report AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
  ORDER BY a.sort, a.id
$$;
"""

GRANTS = {
    "cf_api": ["cf_file_open(uuid, uuid)", "cf_held_image(uuid)", "cf_pending_images()",
               "cf_decide_image(uuid, boolean)"],
    "cf_worker": ["cf_image_scope(uuid)"],
    "cf_api, cf_worker": ["cf_report_decidable(text, uuid, uuid)", "cf_word_filter()"],
    None: ["cf_image_reported(uuid, text, uuid, timestamptz)", "cf_image_rudel(text, uuid, uuid, boolean, jsonb)",
           "cf_image_needs_approval(text, uuid, uuid, boolean, jsonb, uuid)", "cf_trg_report_images()",
           "cf_trg_report_decidable()", "cf_trg_link_preview_held()"],
}

# Stand vor 0061 (0021, 0022 bzw. 0028, search_path aus 0043) für den Downgrade
OLD_FUNCTIONS = """
CREATE OR REPLACE FUNCTION cf_report_threshold(p_type text, p_target uuid, p_threshold integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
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

CREATE OR REPLACE FUNCTION cf_trg_attachment_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM cf_attachment_scope(NEW.owner_type, NEW.owner_id);
  NEW.conversation_id := s.s_conversation_id; NEW.rudel_id := s.s_rudel_id;
  NEW.participant_ids := s.s_participant_ids; NEW.aud_club := s.s_aud_club; NEW.aud_rudel := s.s_aud_rudel;
  NEW.aud_members := s.s_aud_members; NEW.aud_always := s.s_aud_always; NEW.in_window := s.s_in_window;
  NEW.in_window_committed := NEW.owner_type <> 'message' OR s.s_in_window;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION cf_reported_attachments(p_report uuid)
RETURNS TABLE (id uuid, file_id uuid, owner_type text, owner_id uuid, kind text, mime text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.name
  FROM report r JOIN attachment a
    ON (r.target_type = 'attachment' AND a.id = r.target_id)
    OR (r.target_type IN ('message', 'news_post') AND a.owner_type = r.target_type AND a.owner_id = r.target_id)
  WHERE r.id = p_report AND cf_reviews(r.scope, r.rudel_id, r.target_author_id)
  ORDER BY a.sort, a.id
$$;
"""

# Bilder mit schon offenen Meldungen: ab dem Update ausgeblendet
BACKFILL = """
UPDATE attachment SET review_state = 'reported'
WHERE kind = 'image' AND cf_image_reported(id, owner_type, owner_id, created_at)
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for role, fns in GRANTS.items():
        for fn in fns:
            op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
            if role:
                op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO {role}")
    op.execute("""UPDATE report SET decidable = false WHERE status IN ('open', 'escalated')
                    AND NOT cf_report_decidable(scope, rudel_id, target_author_id)""")
    op.execute(BACKFILL)
    op.execute("""UPDATE message SET link_preview = link_preview WHERE link_preview->>'title' IS NOT NULL
                    AND id IN (SELECT target_id FROM report WHERE target_type = 'message'
                               AND status IN ('open', 'escalated'))""")
    op.get_bind().execute(
        text("""INSERT INTO club_rules (id, version, body) SELECT :id, 1, :b
                WHERE NOT EXISTS (SELECT 1 FROM member) AND NOT EXISTS (SELECT 1 FROM club_rules)"""),
        {"id": stable("club_rules"), "b": BODY})


def downgrade() -> None:
    op.execute("DROP TRIGGER report_images ON report")
    op.execute("DROP TRIGGER report_decidable ON report")
    op.execute("DROP TRIGGER message_link_preview_held ON message")
    op.execute("UPDATE message SET link_preview = link_preview - 'held' WHERE link_preview->>'held' IS NOT NULL")
    op.execute(OLD_FUNCTIONS)
    op.execute("DROP POLICY attachment_review ON attachment")
    fns = ", ".join(fn for group in GRANTS.values() for fn in group)
    op.execute(f"DROP FUNCTION {fns}")
    op.execute("ALTER TABLE report DROP COLUMN decidable")
    op.execute("DROP TABLE word_filter")
    op.execute("REVOKE UPDATE (size, updated_at) ON attachment FROM cf_api")
    op.execute("GRANT UPDATE ON attachment TO cf_api")
    op.execute("ALTER TABLE attachment DROP COLUMN review_state")
