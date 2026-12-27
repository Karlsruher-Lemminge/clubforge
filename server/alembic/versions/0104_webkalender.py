"""Kalender für die Vereinswebsite (web_calendars.py, F-CAL-03): ein öffentlicher Link zu kommenden Terminen.

- `web_calendar` pflegen nur Vereins-Admins. Vom Link kennt der Server nur die Prüfsumme, wie bei `screen` (0081).
- `cf_public_occurrences` wählt aus, was ohne Konto sichtbar sein darf. Bildschirm und Website nutzen dieselbe Auswahl,
  damit eine Regel nicht an einer der beiden Stellen vergessen wird; `cf_screen` zeigt danach dasselbe wie vorher.
- Termin-IDs gibt `cf_web_calendar` nur an die API: Nach außen geht eine abgeleitete Kennung.

Revision ID: 0104
"""

from alembic import op

revision = "0104"
down_revision = "0103"
branch_labels = None
depends_on = None

# Auswahl in cf_screen nach 0081 und 0083
OLD = """SELECT coalesce(o.title_override, e.title) AS title, o.start_at, o.end_at, e.all_day,
             CASE WHEN s.show_location THEN coalesce(o.location_override, e.location) END AS location, CASE WHEN s.show_location THEN coalesce(o.meeting_override, e.meeting) END AS meeting,
             o.cancelled_at IS NOT NULL AS cancelled,
             (SELECT coalesce(jsonb_agg(r.name ORDER BY r.name), '[]')
              FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
              WHERE NOT o.aud_club AND r.id = ANY (s.rudel_ids) AND r.visibility <> 'private') AS groups
      FROM occurrence o JOIN event e ON e.id = o.event_id
      WHERE e.deleted_at IS NULL AND o.end_at > now()
        AND o.start_at < (date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') + make_interval(days => s.days))
                         AT TIME ZONE 'Europe/Berlin'
        AND (o.aud_club OR EXISTS (SELECT 1 FROM unnest(s.rudel_ids) g(id)
                                   WHERE o.aud_rudel ? g.id::text
                                     AND cf_integration_audience_ok(false, o.aud_rudel, g.id)))
      ORDER BY o.start_at, title LIMIT 60"""  # noqa: E501
NEW = """SELECT p.title, p.start_at, p.end_at, p.all_day, p.location, p.meeting, p.cancelled, p.groups
      FROM cf_public_occurrences(s.rudel_ids, true, s.days, s.show_location, 60) p"""

SCHEMA = """
CREATE TABLE web_calendar (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  token_hash text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true,
  rudel_ids uuid[] NOT NULL DEFAULT '{}',
  groups_only boolean NOT NULL DEFAULT false,
  days integer NOT NULL DEFAULT 90 CHECK (days BETWEEN 1 AND 366),
  show_location boolean NOT NULL DEFAULT true,
  theme text NOT NULL DEFAULT 'auto' CHECK (theme IN ('auto', 'light', 'dark')),
  domains text[] NOT NULL DEFAULT '{}',
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT groups_only OR cardinality(rudel_ids) > 0)
);
ALTER TABLE web_calendar ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON web_calendar FROM cf_powersync;
CREATE POLICY web_calendar_admin ON web_calendar TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());

-- Termine an den ganzen Verein (mit `p_club`) und die gewählter, nicht privater Gruppen. Läuft mit den Rechten der
-- aufrufenden DEFINER-Funktion und ist für niemanden sonst aufrufbar.
CREATE FUNCTION cf_public_occurrences(p_rudel uuid[], p_club boolean, p_days integer, p_location boolean,
                                      p_limit integer)
RETURNS TABLE (id uuid, title text, start_at timestamptz, end_at timestamptz, all_day boolean, tzid text,
               location text, meeting jsonb, cancelled boolean, groups jsonb, departments jsonb)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS
$$
  SELECT o.id, coalesce(o.title_override, e.title), o.start_at, o.end_at, e.all_day, e.tzid,
         CASE WHEN p_location THEN coalesce(o.location_override, e.location) END,
         CASE WHEN p_location THEN coalesce(o.meeting_override, e.meeting) END,
         o.cancelled_at IS NOT NULL,
         (SELECT coalesce(jsonb_agg(r.name ORDER BY r.name), '[]')
          FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
          WHERE NOT o.aud_club AND r.id = ANY (p_rudel) AND r.visibility <> 'private'),
         (SELECT coalesce(jsonb_agg(DISTINCT d.name), '[]')
          FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
          JOIN department d ON d.id = r.department_id
          WHERE NOT o.aud_club AND r.id = ANY (p_rudel) AND r.visibility <> 'private')
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE e.deleted_at IS NULL AND o.end_at > now()
    AND o.start_at < (date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') + make_interval(days => p_days))
                     AT TIME ZONE 'Europe/Berlin'
    AND ((p_club AND o.aud_club) OR EXISTS (SELECT 1 FROM unnest(p_rudel) g(id)
                               WHERE o.aud_rudel ? g.id::text
                                 AND cf_integration_audience_ok(false, o.aud_rudel, g.id)))
  ORDER BY o.start_at, 2 LIMIT p_limit
$$;
REVOKE ALL ON FUNCTION cf_public_occurrences(uuid[], boolean, integer, boolean, integer) FROM PUBLIC, cf_api, cf_worker;

CREATE FUNCTION cf_web_calendar(p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE s web_calendar;
BEGIN
  SELECT * INTO s FROM web_calendar WHERE token_hash = p_hash AND active;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  UPDATE web_calendar SET last_seen_at = now()
  WHERE id = s.id AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes');
  RETURN jsonb_build_object('id', s.id, 'name', s.name, 'theme', s.theme, 'domains', to_jsonb(s.domains),
    'events', (SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.start_at, p.title), '[]')
               FROM cf_public_occurrences(s.rudel_ids, NOT s.groups_only, s.days, s.show_location, 500) p));
END
$$;
REVOKE ALL ON FUNCTION cf_web_calendar(text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_web_calendar(text) TO cf_api;
"""


def screen(old: str, new: str) -> str:
    """Auswahl in `cf_screen` austauschen; weicht die Funktion ab, bricht die Migration ab statt still zu verlieren"""
    return f"""
DO $do$
DECLARE d text := pg_get_functiondef('cf_screen(text)'::regprocedure);
BEGIN
  IF position($old${old}$old$ IN d) = 0 THEN RAISE EXCEPTION 'cf_screen: Stelle fehlt'; END IF;
  EXECUTE replace(d, $old${old}$old$, $new${new}$new$);
END $do$"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(screen(OLD, NEW))


def downgrade() -> None:
    op.execute(screen(NEW, OLD))
    op.execute("DROP FUNCTION cf_web_calendar(text)")
    op.execute("DROP FUNCTION cf_public_occurrences(uuid[], boolean, integer, boolean, integer)")
    op.execute("DROP TABLE web_calendar")
