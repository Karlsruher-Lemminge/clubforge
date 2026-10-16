"""Terminvorschau: Termine offener Gruppen als Vorschau im Kalender (opt-in je Gruppe).

- rudel.preview_events: von Gruppen- und Vereins-Admins gesetzt (`rudel.update`). Nur bei Sichtbarkeit „offen“ oder
  „auf Anfrage“; wird eine Gruppe privat, setzt ein Trigger die Vorschau zurück.
- event_preview: schmale Tabelle, je (Einzeltermin, Gruppe mit Vorschau) eine Zeile mit genau Titel, Ganztägig, Beginn,
  Ende und Absage. Kein Ort, keine Beschreibung, keine Zusagen oder Personen. Nur Termine an Gruppen
  (`visibility = 'rudel'`), die heute (Vereinszeit) oder später beginnen und in den nächsten 90 Tagen liegen.
- Gepflegt von Triggern an occurrence, event, event_rudel und rudel über `cf_refresh_event_preview(Einzeltermine)`;
  das Weiterrücken des Fensters übernimmt der Worker stündlich (`refresh_windows`, Aufruf mit NULL = alles).
- Lesen dürfen alle Mitglieder (RLS wie sync_member_public), im Sync ein gemeinsamer Bucket (`events_open_preview`).
  Eigene Gruppen blendet die App aus; ihre echten Termine hat sie ohnehin. Keine Benachrichtigungen, kein Digest, kein
  Kalender-Abo und kein Google-Kalender: die lesen nur occurrence und event.

Revision ID: 0032
"""

from alembic import op

revision = "0032"
down_revision = "0031"

# Was es geben soll; die ID ist deterministisch wie in sync_member_rudel_field (authz.preview_id rechnet dieselbe)
SOURCE = """
CREATE VIEW cf_event_preview_source AS
SELECT md5('event_preview/' || o.id || '/' || r.id)::uuid AS id, o.id AS occurrence_id, r.id AS rudel_id,
       coalesce(o.title_override, e.title) AS title, e.all_day, o.start_at, o.end_at, o.cancelled_at
FROM occurrence o
JOIN event e ON e.id = o.event_id
JOIN event_rudel er ON er.event_id = e.id
JOIN rudel r ON r.id = er.rudel_id
WHERE e.visibility = 'rudel' AND e.deleted_at IS NULL
  AND r.preview_events AND r.visibility <> 'private' AND r.archived_at IS NULL
  AND o.start_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin'
  AND o.start_at < now() + interval '90 days';
"""

SCHEMA = """
ALTER TABLE rudel ADD COLUMN preview_events boolean NOT NULL DEFAULT false;

CREATE TABLE event_preview (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id) ON DELETE CASCADE,
  rudel_id uuid NOT NULL REFERENCES rudel(id) ON DELETE CASCADE,
  title text NOT NULL,
  all_day boolean NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  cancelled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON event_preview (occurrence_id);
CREATE INDEX ON event_preview (rudel_id);
"""

FUNCTIONS = """
-- occ NULL: alles abgleichen (Worker, Fenster); sonst nur diese Einzeltermine
CREATE FUNCTION cf_refresh_event_preview(occ uuid[]) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  DELETE FROM event_preview p WHERE (occ IS NULL OR p.occurrence_id = ANY (occ))
    AND NOT EXISTS (SELECT 1 FROM cf_event_preview_source s WHERE s.id = p.id);
  INSERT INTO event_preview AS p (id, occurrence_id, rudel_id, title, all_day, start_at, end_at, cancelled_at)
  SELECT id, occurrence_id, rudel_id, title, all_day, start_at, end_at, cancelled_at
  FROM cf_event_preview_source s WHERE occ IS NULL OR s.occurrence_id = ANY (occ)
  ON CONFLICT (id) DO UPDATE SET title = excluded.title, all_day = excluded.all_day, start_at = excluded.start_at,
    end_at = excluded.end_at, cancelled_at = excluded.cancelled_at, updated_at = now()
  WHERE (p.title, p.all_day, p.start_at, p.end_at, p.cancelled_at)
        IS DISTINCT FROM (excluded.title, excluded.all_day, excluded.start_at, excluded.end_at, excluded.cancelled_at);
$$;

-- Einzeltermine eines Termins: im Fenster und alle, die schon eine Vorschau haben
CREATE FUNCTION cf_event_preview_occurrences(ev uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT coalesce(array_agg(id), '{}') FROM (
    SELECT id FROM occurrence WHERE event_id = ev AND start_at >= now() - interval '1 day'
                                AND start_at < now() + interval '90 days'
    UNION SELECT p.occurrence_id FROM event_preview p JOIN occurrence o ON o.id = p.occurrence_id WHERE o.event_id = ev
  ) x
$$;

CREATE FUNCTION cf_trg_event_preview_occurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_event_preview(ARRAY[NEW.id]);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_event_preview_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_event_preview(cf_event_preview_occurrences(NEW.id));
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_event_preview_event_rudel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_event_preview(cf_event_preview_occurrences(coalesce(NEW.event_id, OLD.event_id)));
  RETURN NULL;
END
$$;

-- Private Gruppen haben nie eine Vorschau (auch nicht nach einem Wechsel der Sichtbarkeit)
CREATE FUNCTION cf_trg_rudel_preview_private() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.visibility = 'private' THEN
    NEW.preview_events := false;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_event_preview_rudel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_event_preview(ARRAY(
    SELECT o.id FROM occurrence o JOIN event_rudel er ON er.event_id = o.event_id
    WHERE er.rudel_id = NEW.id AND o.start_at >= now() - interval '1 day' AND o.start_at < now() + interval '90 days'
    UNION SELECT occurrence_id FROM event_preview WHERE rudel_id = NEW.id));
  RETURN NULL;
END
$$;
"""

TRIGGERS = """
CREATE TRIGGER occurrence_event_preview AFTER INSERT OR UPDATE OF start_at, end_at, cancelled_at, title_override
  ON occurrence FOR EACH ROW EXECUTE FUNCTION cf_trg_event_preview_occurrence();
CREATE TRIGGER event_event_preview AFTER UPDATE OF title, all_day, visibility, deleted_at
  ON event FOR EACH ROW EXECUTE FUNCTION cf_trg_event_preview_event();
CREATE TRIGGER event_rudel_event_preview AFTER INSERT OR DELETE
  ON event_rudel FOR EACH ROW EXECUTE FUNCTION cf_trg_event_preview_event_rudel();
CREATE TRIGGER rudel_preview_private BEFORE INSERT OR UPDATE OF visibility, preview_events
  ON rudel FOR EACH ROW EXECUTE FUNCTION cf_trg_rudel_preview_private();
CREATE TRIGGER rudel_event_preview AFTER UPDATE OF preview_events, visibility, archived_at
  ON rudel FOR EACH ROW
  WHEN ((OLD.preview_events, OLD.visibility, OLD.archived_at) IS DISTINCT FROM
        (NEW.preview_events, NEW.visibility, NEW.archived_at))
  EXECUTE FUNCTION cf_trg_event_preview_rudel();
"""

FUNCTION_SIGNATURES = [
    "cf_refresh_event_preview(uuid[])", "cf_event_preview_occurrences(uuid)", "cf_trg_event_preview_occurrence()",
    "cf_trg_event_preview_event()", "cf_trg_event_preview_event_rudel()", "cf_trg_rudel_preview_private()",
    "cf_trg_event_preview_rudel()",
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(SOURCE)
    op.execute(FUNCTIONS)
    op.execute(TRIGGERS)
    # DEFINER-Härtung (0029): niemand außer dem Eigentümer; den Abgleich des Fensters ruft der Worker auf
    for fn in FUNCTION_SIGNATURES:
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
    op.execute("GRANT EXECUTE ON FUNCTION cf_refresh_event_preview(uuid[]) TO cf_worker")
    op.execute("REVOKE ALL ON cf_event_preview_source FROM PUBLIC, cf_api, cf_worker")
    op.execute("ALTER TABLE event_preview ENABLE ROW LEVEL SECURITY")
    op.execute("CREATE POLICY event_preview_select ON event_preview FOR SELECT TO cf_api "
               "USING (cf_member() IS NOT NULL)")
    op.execute("SELECT cf_refresh_event_preview(NULL)")
    op.execute("ALTER PUBLICATION powersync ADD TABLE event_preview")


def downgrade() -> None:
    op.execute("ALTER PUBLICATION powersync DROP TABLE event_preview")
    for t in ("occurrence_event_preview ON occurrence", "event_event_preview ON event",
              "event_rudel_event_preview ON event_rudel", "rudel_preview_private ON rudel",
              "rudel_event_preview ON rudel"):
        op.execute(f"DROP TRIGGER {t}")
    op.execute(f"DROP FUNCTION {', '.join(FUNCTION_SIGNATURES)}")
    op.execute("DROP VIEW cf_event_preview_source")
    op.execute("DROP TABLE event_preview")
    op.execute("ALTER TABLE rudel DROP COLUMN preview_events")
