"""Anwesenheit (F-RSVP-06, Modul `attendance`): Verantwortliche und Vereins-Admins haken ab, wer beim Termin war.

- `attendance`: je Einzeltermin und Person höchstens eine Zeile, ID `stable('attendance', occurrence_id, member_id)`.
  Nicht an der Zusage: Zusagen liegen auf den Geräten aller, die den Termin sehen, und es kommen auch Personen ohne
  Zusage. `marked_at` ist der Zeitpunkt der Erfassung auf dem Gerät (vom Server begrenzt), `received_at` der Eingang
  beim Server; `received_at` bleibt auf dem Server.
- Lesen: die Person selbst, Verantwortliche des Termins (Event oder abweichend am Einzeltermin) und Vereins-Admins,
  diese nur zu Terminen, die sie selbst sehen (SPEC.md § 4.1: Admins sind keine stillen Mitleser).
  Die RLS rechnet das selbst aus (`cf_my_attendance_occurrence_ids`), der Sync liest `aud_members`: Verantwortliche und
  aktive Vereins-Admins, ein Bucket je Person. Trigger ziehen die Spalte nach, wenn sich Verantwortliche, Admin-Recht,
  Event oder Sync-Fenster ändern. Bewusst eigene Trigger statt einer Änderung an `cf_refresh_occurrence_audience`.
- `attendance_total`: Zahl je Termin für Einträge, die es nicht mehr gibt (Aufbewahrungsfrist, Anonymisierung). Nicht in
  der Publication und nicht in `occurrence_stats`: Das ginge an alle, die den Termin sehen.
- `attendance_withdrawn`: wann ein Eintrag zurückgenommen wurde (ID wie der Eintrag), nur auf dem Server. Sonst trüge
  ein älterer Offline-Eintrag, der danach eintrifft, die Person wieder ein. Fällt weg, sobald nichts Älteres mehr käme.
- Ein Einzeltermin mit Anwesenheit wird nicht gelöscht (kein Kaskadieren); `cf_occurrence_has_attendance` sagt es auch
  Personen, die die Einträge nicht lesen dürfen.

Revision ID: 0051
"""

from alembic import op

revision = "0051"
down_revision = "0049"

SCHEMA = """
CREATE TABLE attendance (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id),
  member_id uuid NOT NULL REFERENCES member(id),
  present boolean NOT NULL,
  set_by uuid REFERENCES member(id),
  marked_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  aud_members jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true,
  UNIQUE (occurrence_id, member_id)
);
CREATE INDEX ON attendance (member_id);

CREATE TABLE attendance_withdrawn (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  marked_at timestamptz NOT NULL
);
CREATE INDEX ON attendance_withdrawn (occurrence_id);
REVOKE ALL ON attendance_withdrawn FROM cf_powersync;

CREATE TABLE attendance_total (
  id uuid PRIMARY KEY REFERENCES occurrence(id),
  present int NOT NULL DEFAULT 0 CHECK (present >= 0),
  absent int NOT NULL DEFAULT 0 CHECK (absent >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON attendance_total FROM cf_api, cf_powersync;
GRANT SELECT ON attendance_total TO cf_api;
"""

FUNCTIONS = """
-- RLS: Termine, für die ich verantwortlich bin (Event oder abweichend am Einzeltermin, F-EVT-08)
CREATE FUNCTION cf_my_attendance_occurrence_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT o.id FROM event_responsible r JOIN event e ON e.id = r.event_id JOIN occurrence o ON o.event_id = e.id
        WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
  UNION SELECT r.occurrence_id FROM occurrence_responsible r JOIN occurrence o ON o.id = r.occurrence_id
        JOIN event e ON e.id = o.event_id WHERE r.member_id = cf_member() AND e.deleted_at IS NULL
$$;

CREATE FUNCTION cf_occurrence_has_attendance(o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM attendance WHERE occurrence_id = o)
      OR EXISTS (SELECT 1 FROM attendance_total WHERE id = o)
$$;

-- Wer die Einträge anderer bekommt: Verantwortliche (nicht bei gelöschtem Event) und aktive Vereins-Admins, die den
-- Termin sehen (wie cf_visible_occurrence_ids, hier über die Zielgruppe des Termins)
CREATE FUNCTION cf_attendance_audience(o uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_json_ids(
    ARRAY(SELECT r.member_id::text FROM occurrence x JOIN event e ON e.id = x.event_id
          JOIN event_responsible r ON r.event_id = e.id WHERE x.id = o AND e.deleted_at IS NULL)
    || ARRAY(SELECT r.member_id::text FROM occurrence x JOIN event e ON e.id = x.event_id
             JOIN occurrence_responsible r ON r.occurrence_id = x.id WHERE x.id = o AND e.deleted_at IS NULL)
    || ARRAY(SELECT m.id::text FROM member m JOIN occurrence x ON x.id = o
             WHERE m.is_club_admin AND m.status = 'active'
               AND (x.aud_club OR x.aud_members ? m.id::text OR x.aud_always ? m.id::text
                    OR EXISTS (SELECT 1 FROM rudel_membership rm
                               WHERE rm.member_id = m.id AND x.aud_rudel ? rm.rudel_id::text))))
$$;

-- schreibt nur geänderte Zeilen (sonst unnötige Replikation)
CREATE FUNCTION cf_refresh_attendance(o uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE attendance a SET aud_members = x.aud, in_window = x.in_window
  FROM (SELECT cf_attendance_audience(o) AS aud, in_window FROM occurrence WHERE id = o) x
  WHERE a.occurrence_id = o AND (a.aud_members, a.in_window) IS DISTINCT FROM (x.aud, x.in_window)
$$;

CREATE FUNCTION cf_trg_attendance_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  -- Admin-Wechsel (cf_trg_attendance_admin) sieht diese Zeile vor dem Commit nicht: einer wartet auf den anderen
  PERFORM pg_advisory_xact_lock_shared(hashtext('cf_attendance_admin'));
  NEW.aud_members := cf_attendance_audience(NEW.occurrence_id);
  NEW.in_window := (SELECT in_window FROM occurrence WHERE id = NEW.occurrence_id);
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_attendance_occurrence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$ BEGIN PERFORM cf_refresh_attendance(NEW.id); RETURN NULL; END $$;

CREATE FUNCTION cf_trg_attendance_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM 1 FROM occurrence WHERE event_id = NEW.id ORDER BY id FOR NO KEY UPDATE;  -- wie bei den Verantwortlichen
  -- Zu einem gelöschten Event liest und berichtigt niemand mehr Einträge (Art. 16 DSGVO), und wiederherstellen lässt es
  -- sich nicht: Es bleibt nur die Zahl, wie nach der Frist (`attendance.freeze`)
  IF NEW.deleted_at IS NOT NULL THEN
    DELETE FROM attendance_withdrawn w USING occurrence o WHERE o.id = w.occurrence_id AND o.event_id = NEW.id;
    WITH gone AS (
      DELETE FROM attendance a USING occurrence o WHERE o.id = a.occurrence_id AND o.event_id = NEW.id
      RETURNING a.occurrence_id, a.present)
    INSERT INTO attendance_total (id, present, absent)
    SELECT occurrence_id, count(*) FILTER (WHERE present), count(*) FILTER (WHERE NOT present)
    FROM gone GROUP BY occurrence_id
    ON CONFLICT (id) DO UPDATE SET present = attendance_total.present + excluded.present,
      absent = attendance_total.absent + excluded.absent, updated_at = now();
  END IF;
  PERFORM cf_refresh_attendance(o.id) FROM occurrence o
  WHERE o.event_id = NEW.id AND EXISTS (SELECT 1 FROM attendance a WHERE a.occurrence_id = o.id);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_attendance_event_responsible() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE events uuid[];
BEGIN
  events := ARRAY[CASE WHEN TG_OP <> 'INSERT' THEN OLD.event_id END, CASE WHEN TG_OP <> 'DELETE' THEN NEW.event_id END];
  -- erst der Termin, dann die Einträge, wie `attendance.set`: So wartet der Wechsel auf ein Abhaken, dessen Zeile er
  -- noch nicht sieht, und die beiden verklemmen sich nicht
  PERFORM 1 FROM occurrence WHERE event_id = ANY (events) ORDER BY id FOR NO KEY UPDATE;
  PERFORM cf_refresh_attendance(o.id) FROM occurrence o
  WHERE o.event_id = ANY (events) AND EXISTS (SELECT 1 FROM attendance a WHERE a.occurrence_id = o.id);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_attendance_occurrence_responsible() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  -- wie bei den Verantwortlichen des Events; beim Löschen sperrt der Fremdschlüssel den Termin nicht
  PERFORM 1 FROM occurrence WHERE id IN (OLD.occurrence_id, NEW.occurrence_id) ORDER BY id FOR NO KEY UPDATE;
  IF TG_OP <> 'INSERT' THEN PERFORM cf_refresh_attendance(OLD.occurrence_id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM cf_refresh_attendance(NEW.occurrence_id); END IF;
  RETURN NULL;
END
$$;

-- Für Rechtewechsel über viele Termine: erst die Termine, die Einträge haben oder gerade bekommen können, dann das
-- Gegenstück zu cf_trg_attendance_insert (Reihenfolge wie `attendance.set`). Ohne die Termine überschriebe ein
-- gleichzeitiger Wechsel der Verantwortlichen die Zielgruppe mit einem veralteten Stand
CREATE FUNCTION cf_lock_attendance() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM 1 FROM occurrence o
  WHERE o.in_window AND (o.start_at < now() + interval '1 hour'
                         OR EXISTS (SELECT 1 FROM attendance a WHERE a.occurrence_id = o.id))
  ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext('cf_attendance_admin'));
END
$$;

-- Vereins-Admin geworden, abgegeben oder ausgetreten. Nur im Sync-Fenster: Außerhalb liest kein Stream `aud_members`;
-- kommt ein Termin zurück, frischt `occurrence_attendance` auf (60.000 Einträge dauerten sonst ~10 s)
CREATE FUNCTION cf_trg_attendance_admin() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM cf_lock_attendance();
  PERFORM cf_refresh_attendance(o)
  FROM (SELECT DISTINCT occurrence_id AS o FROM attendance WHERE in_window ORDER BY 1) x;
  RETURN NULL;
END
$$;

-- Ein Vereins-Admin tritt einer Gruppe bei oder aus: sieht deren Termine jetzt oder nicht mehr
CREATE FUNCTION cf_trg_attendance_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  m uuid := coalesce(NEW.member_id, OLD.member_id);
  r uuid := coalesce(NEW.rudel_id, OLD.rudel_id);
  admin boolean;
BEGIN
  -- FOR SHARE wartet auf ein gleichzeitig vergebenes Admin-Recht, dessen Trigger diese Mitgliedschaft nicht sieht
  SELECT is_club_admin INTO admin FROM member WHERE id = m FOR SHARE;
  IF admin THEN
    PERFORM cf_lock_attendance();
    PERFORM cf_refresh_attendance(o.id) FROM (
      SELECT x.id FROM event_rudel er JOIN occurrence x ON x.event_id = er.event_id
      WHERE er.rudel_id = r AND x.in_window AND EXISTS (SELECT 1 FROM attendance a WHERE a.occurrence_id = x.id)
      ORDER BY x.id) o;
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION cf_my_attendance_occurrence_ids(), cf_occurrence_has_attendance(uuid),
  cf_attendance_audience(uuid), cf_refresh_attendance(uuid), cf_trg_attendance_insert(), cf_trg_attendance_occurrence(),
  cf_trg_attendance_event(), cf_trg_attendance_event_responsible(), cf_trg_attendance_occurrence_responsible(),
  cf_lock_attendance(), cf_trg_attendance_admin(), cf_trg_attendance_membership() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_my_attendance_occurrence_ids() TO cf_api;
-- auch der Worker: Er gleicht Serien ab (events.existing)
GRANT EXECUTE ON FUNCTION cf_occurrence_has_attendance(uuid) TO cf_api, cf_worker;

CREATE TRIGGER attendance_audience BEFORE INSERT ON attendance
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attendance_insert();
CREATE TRIGGER occurrence_attendance
  AFTER UPDATE OF event_id, in_window, aud_club, aud_rudel, aud_members, aud_always ON occurrence
  FOR EACH ROW WHEN ((OLD.event_id, OLD.in_window, OLD.aud_club, OLD.aud_rudel, OLD.aud_members, OLD.aud_always)
    IS DISTINCT FROM (NEW.event_id, NEW.in_window, NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always))
  EXECUTE FUNCTION cf_trg_attendance_occurrence();
CREATE TRIGGER event_attendance AFTER UPDATE OF deleted_at ON event
  FOR EACH ROW WHEN ((OLD.deleted_at IS NULL) <> (NEW.deleted_at IS NULL)) EXECUTE FUNCTION cf_trg_attendance_event();
CREATE TRIGGER event_responsible_attendance AFTER INSERT OR UPDATE OR DELETE ON event_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attendance_event_responsible();
CREATE TRIGGER occurrence_responsible_attendance AFTER INSERT OR UPDATE OR DELETE ON occurrence_responsible
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attendance_occurrence_responsible();
CREATE TRIGGER member_attendance_admin AFTER UPDATE OF is_club_admin, status ON member
  FOR EACH ROW WHEN ((OLD.is_club_admin AND OLD.status = 'active')
                     IS DISTINCT FROM (NEW.is_club_admin AND NEW.status = 'active'))
  EXECUTE FUNCTION cf_trg_attendance_admin();
CREATE TRIGGER membership_attendance AFTER INSERT OR DELETE ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_attendance_membership();
CREATE TRIGGER member_attendance_new_admin AFTER INSERT ON member
  FOR EACH ROW WHEN (NEW.is_club_admin AND NEW.status = 'active') EXECUTE FUNCTION cf_trg_attendance_admin();
"""

MINE = "occurrence_id = ANY (ARRAY(SELECT cf_my_attendance_occurrence_ids()))"
SEEN = "occurrence_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids()))"
MANAGE = f"((SELECT cf_is_club_admin()) AND {SEEN}) OR {MINE}"

RLS = f"""
ALTER TABLE attendance ENABLE ROW LEVEL SECURITY;
CREATE POLICY attendance_select ON attendance FOR SELECT TO cf_api USING (member_id = cf_member() OR {MANAGE});
CREATE POLICY attendance_insert ON attendance FOR INSERT TO cf_api WITH CHECK ({MANAGE});
CREATE POLICY attendance_update ON attendance FOR UPDATE TO cf_api USING ({MANAGE}) WITH CHECK ({MANAGE});
CREATE POLICY attendance_delete ON attendance FOR DELETE TO cf_api USING ({MANAGE});
ALTER TABLE attendance_withdrawn ENABLE ROW LEVEL SECURITY;
CREATE POLICY attendance_withdrawn_all ON attendance_withdrawn FOR ALL TO cf_api USING ({MANAGE}) WITH CHECK ({MANAGE});
ALTER TABLE attendance_total ENABLE ROW LEVEL SECURITY;
CREATE POLICY attendance_total_select ON attendance_total FOR SELECT TO cf_api
  USING ({MANAGE.replace("occurrence_id =", "id =")});
ALTER PUBLICATION powersync ADD TABLE attendance;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(RLS)


def downgrade() -> None:
    op.execute("""
DROP TRIGGER membership_attendance ON rudel_membership;
DROP TRIGGER member_attendance_new_admin ON member;
DROP TRIGGER member_attendance_admin ON member;
DROP TRIGGER occurrence_responsible_attendance ON occurrence_responsible;
DROP TRIGGER event_responsible_attendance ON event_responsible;
DROP TRIGGER event_attendance ON event;
DROP TRIGGER occurrence_attendance ON occurrence;
DROP TABLE attendance_total, attendance_withdrawn, attendance;
DROP FUNCTION cf_trg_attendance_membership(), cf_trg_attendance_admin(), cf_trg_attendance_occurrence_responsible(),
  cf_trg_attendance_event_responsible(), cf_trg_attendance_event(), cf_trg_attendance_occurrence(),
  cf_trg_attendance_insert(), cf_lock_attendance(), cf_refresh_attendance(uuid), cf_attendance_audience(uuid),
  cf_occurrence_has_attendance(uuid), cf_my_attendance_occurrence_ids();
""")
