"""Wartungsfenster, Systemhinweise (F-ADM-10, NF-AVAIL-01) und Gäste zur Zusage (F-RSVP-04).

- maintenance_window: geplante Wartung (Beginn, voraussichtliches Ende, optionaler Text). Geht an alle Mitglieder
  (Stream `club`), auch abgesagte Fenster: Die App entscheidet ohne Server, was gerade gilt (Gerätezeit gegen Fenster),
  die Admin-Seite listet auch abgesagte. Anlegen, Ändern und Absagen nur Vereins-Admins (Command und RLS).
- system_notice: Hinweisbanner für alle mit Text, Stufe (`info`/`warning`) und optionalem Ablauf; wie oben.
- commitment_guest: Gäste einer Zusage (Name Pflicht, Notiz optional). ID
  `stable('commitment_guest', occurrence_id, host_member_id, pos)` mit pos = 0, 1, …; der Command ersetzt die Liste.
  Zielgruppe wie die Zusage (aud_* und in_window per Trigger kopiert), also auch die eingeschränkte Teilnehmerliste
  (F-RSVP-02). Die eigenen Gäste bekommt die Person zusätzlich über den Stream `me`. Belegte Plätze = „Dabei“ + deren
  Gäste (F-RSVP-03 AK1), die Zahl der Gäste steht in occurrence_stats.guests (Teilnehmerliste kann für das Gerät
  eingeschränkt sein). Zählen und Nachrücken laufen über SECURITY-DEFINER-Funktionen (cf_occurrence_counts,
  cf_promote_waitlist): Unter RLS sah ein Mitglied bei „Teilnehmerliste nur für Verantwortliche“ nur die eigene Zusage,
  Limit, Warteliste und occurrence_stats waren dann falsch.
- event.allow_guests / event.max_guests: „Gäste erlaubt; max. Gäste pro Zusage“ (F-RSVP-02, Standard aus; 1).

Revision ID: 0020
"""

from alembic import op

revision = "0020"
down_revision = "0019"

NEW_TABLES = ["maintenance_window", "system_notice", "commitment_guest"]
AUD = """
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  aud_always jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true"""

SCHEMA = f"""
CREATE TABLE maintenance_window (
  id uuid PRIMARY KEY,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  message text CHECK (length(message) <= 500),
  created_by uuid REFERENCES member(id),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);

CREATE TABLE system_notice (
  id uuid PRIMARY KEY,
  message text NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
  level text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warning')),
  expires_at timestamptz,
  created_by uuid REFERENCES member(id),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE commitment_guest (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL REFERENCES occurrence(id),
  commitment_id uuid NOT NULL REFERENCES commitment(id) ON DELETE CASCADE,
  host_member_id uuid NOT NULL REFERENCES member(id),
  pos smallint NOT NULL CHECK (pos BETWEEN 0 AND 9),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  note text CHECK (length(note) <= 140),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),{AUD}
);
CREATE INDEX ON commitment_guest (commitment_id);
CREATE INDEX ON commitment_guest (occurrence_id);
CREATE INDEX ON commitment_guest (host_member_id);

ALTER TABLE event ADD COLUMN allow_guests boolean NOT NULL DEFAULT false,
                  ADD COLUMN max_guests integer NOT NULL DEFAULT 1 CHECK (max_guests BETWEEN 1 AND 10);
ALTER TABLE occurrence_stats ADD COLUMN guests integer NOT NULL DEFAULT 0;
"""

FUNCTIONS = """
-- Gast übernimmt die Zielgruppe seiner Zusage
CREATE FUNCTION cf_trg_commitment_guest_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  SELECT c.aud_club, c.aud_rudel, c.aud_members, c.aud_always, c.in_window
    INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window
    FROM commitment c WHERE c.id = NEW.commitment_id;
  RETURN NEW;
END
$$;

-- Ändert sich die Zielgruppe der Zusage (cf_refresh_occurrence_audience), folgen ihre Gäste
CREATE FUNCTION cf_trg_commitment_guests() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE commitment_guest SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                              aud_always = NEW.aud_always, in_window = NEW.in_window
  WHERE commitment_id = NEW.id
    AND (aud_club, aud_rudel, aud_members, aud_always, in_window) IS DISTINCT FROM
        (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window);
  RETURN NULL;
END
$$;

-- Schreiben nur Vereins-Admins (Lesen alle Mitglieder)
CREATE FUNCTION cf_is_club_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM member WHERE id = cf_member() AND is_club_admin AND status = 'active') $$;

-- Belegung eines Termins über alle Zusagen, unabhängig von der Teilnehmerliste der handelnden Person (F-RSVP-02):
-- Commands laufen unter RLS, bei „nur Verantwortliche“ sähe ein Mitglied sonst nur die eigene Zusage.
-- guests = Gäste der Zusagen mit „Dabei“; belegt = going + guests (F-RSVP-03 AK1)
CREATE FUNCTION cf_occurrence_counts(o uuid, OUT going int, OUT maybe int, OUT declined int, OUT waitlist int,
                                     OUT guests int, OUT max_waitlist_pos int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT count(*) FILTER (WHERE c.status = 'going')::int, count(*) FILTER (WHERE c.status = 'maybe')::int,
         count(*) FILTER (WHERE c.status = 'declined')::int, count(*) FILTER (WHERE c.status = 'waitlist')::int,
         coalesce((SELECT count(*) FROM commitment_guest g JOIN commitment x ON x.id = g.commitment_id
                   WHERE x.occurrence_id = o AND x.status = 'going'), 0)::int,
         coalesce(max(c.waitlist_pos), 0)::int
  FROM commitment c WHERE c.occurrence_id = o
$$;

-- Nachrücken (F-RSVP-03 AK3): die erste Person der Warteliste, deren Platzbedarf (1 + Gäste) noch passt, sonst die
-- nächste, die passt; so lange, bis niemand mehr passt. Danach Positionen lückenlos. Liefert die Nachgerückten.
-- Die Zeilensperre auf dem Termin hält der aufrufende Command.
CREATE FUNCTION cf_promote_waitlist(o uuid, capacity int, promote boolean) RETURNS SETOF uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE used int; nxt record;
BEGIN
  WHILE promote LOOP
    SELECT c.going + c.guests INTO used FROM cf_occurrence_counts(o) c;
    SELECT w.id, w.member_id INTO nxt FROM commitment w
     WHERE w.occurrence_id = o AND w.status = 'waitlist'
       AND (capacity IS NULL OR used + 1 + (SELECT count(*) FROM commitment_guest g WHERE g.commitment_id = w.id)
                                <= capacity)
     ORDER BY w.waitlist_pos LIMIT 1;
    EXIT WHEN NOT FOUND;
    UPDATE commitment SET status = 'going', waitlist_pos = NULL, updated_at = now() WHERE id = nxt.id;
    RETURN NEXT nxt.member_id;
  END LOOP;
  UPDATE commitment c SET waitlist_pos = r.pos FROM (
    SELECT id, row_number() OVER (ORDER BY waitlist_pos) AS pos FROM commitment
    WHERE occurrence_id = o AND status = 'waitlist') r
  WHERE c.id = r.id AND c.waitlist_pos IS DISTINCT FROM r.pos;
END
$$;

CREATE TRIGGER commitment_guest_audience BEFORE INSERT ON commitment_guest
  FOR EACH ROW EXECUTE FUNCTION cf_trg_commitment_guest_insert();
CREATE TRIGGER commitment_guests AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, in_window ON commitment
  FOR EACH ROW EXECUTE FUNCTION cf_trg_commitment_guests();
"""

ADMIN_TABLES = ["maintenance_window", "system_notice"]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for table in ADMIN_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING (cf_member() IS NOT NULL)")
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin())")
        op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING (cf_member() IS NOT NULL)"
                   " WITH CHECK (cf_is_club_admin())")
    # RLS von commitment greift in der Unterabfrage
    check = "commitment_id = ANY (ARRAY(SELECT id FROM commitment))"
    op.execute("ALTER TABLE commitment_guest ENABLE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY commitment_guest_select ON commitment_guest FOR SELECT TO cf_api USING ({check})")
    op.execute("CREATE POLICY commitment_guest_insert ON commitment_guest FOR INSERT TO cf_api WITH CHECK (true)")
    op.execute(f"CREATE POLICY commitment_guest_update ON commitment_guest FOR UPDATE TO cf_api USING ({check})"
               " WITH CHECK (true)")
    op.execute(f"CREATE POLICY commitment_guest_delete ON commitment_guest FOR DELETE TO cf_api USING ({check})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def downgrade() -> None:
    op.execute("DROP TRIGGER commitment_guests ON commitment")
    for t in reversed(NEW_TABLES):  # entfernt die Tabellen auch aus der Publication, Trigger gehen mit
        op.execute(f"DROP TABLE {t}")
    op.execute("""
ALTER TABLE occurrence_stats DROP COLUMN guests;
ALTER TABLE event DROP COLUMN max_guests, DROP COLUMN allow_guests;
DROP FUNCTION cf_promote_waitlist(uuid, int, boolean), cf_occurrence_counts(uuid), cf_is_club_admin(),
  cf_trg_commitment_guests(), cf_trg_commitment_guest_insert();
""")
