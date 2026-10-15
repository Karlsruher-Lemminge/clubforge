"""Mail-Digest, Onboarding und Google-Kalender-Abgleich (SPEC.md F-NOT-01/03, F-AUTH-04, F-CAL-02, § 8.3).

- member_setting.digest: Häufigkeit der Mail-Zusammenfassung (`off`, `daily` 07:00, `weekly` Montag 07:00, Zeit in
  Europe/Berlin); ohne Zeile gilt der Standard `weekly`. Die Aufträge liegen in `notification_delivery` (Regel `digest`,
  `tag` = Zeitraum, ID deterministisch je Person und Zeitraum), damit Wiederholung, Vorprüfung und Log mitkommen.
- member_setting.onboarded_at: Onboarding erledigt oder übersprungen (F-AUTH-04). Wer sich vor dieser Migration schon
  angemeldet hat (Zeile in `session`), gilt als erledigt.
- gcal_*: optionales Modul `gcal`. Eine Konfiguration (Service-Account-JSON mit CF_SECRET_KEY verschlüsselt, gemeinsamer
  Kalender, an/aus), Zielkalender je Abteilung oder Rudel, Zuordnung Einzeltermin × Kalender → Google-Ereignis und eine
  Warteschlange geänderter Einzeltermine (`gcal_queue.id` = Einzeltermin). Ohne Konfiguration passiert nichts. Alles nur
  für Vereins-Admins (RLS), der Worker arbeitet als cf_worker.
- Die Spike-Funktionen `cf_can_see_*` (0001) fallen weg (siehe SPIKE_FUNCTIONS).
- Härtung aller SECURITY-DEFINER-Funktionen in public (HARDEN, am Ende): kein EXECUTE mehr für PUBLIC und keine andere
  Rolle außer Eigentümer, cf_api und cf_worker; die beiden behalten genau, was sie vorher ausführen durften (sonst
  explizites GRANT). PowerSync ruft keine Funktion auf. Gezielte Entzüge früherer Migrationen (0011, 0022) bleiben.
  Funktionen, die vorher PUBLIC hatten, tragen den Kommentar MARK, damit der Downgrade genau dort PUBLIC zurückgibt.

Revision ID: 0029
"""

import uuid

from sqlalchemy import text

from alembic import op

revision = "0029"
down_revision = "0026"  # vorläufig hinter den Integrationen; Umketten an 0028 macht der Integrator

GCAL_TABLES = ["gcal_config", "gcal_target", "gcal_mapping", "gcal_queue"]
NAMESPACE = uuid.UUID("6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10")  # wie clubforge.ids.stable

SCHEMA = """
ALTER TABLE member_setting
  ADD COLUMN digest text NOT NULL DEFAULT 'weekly' CHECK (digest IN ('off', 'daily', 'weekly')),
  ADD COLUMN onboarded_at timestamptz;

CREATE INDEX notification_delivery_digest ON notification_delivery (member_id, tag) WHERE rule_key = 'digest';

CREATE TABLE gcal_config (
  id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  service_account_enc text,
  client_email text,
  default_calendar_id text CHECK (length(default_calendar_id) BETWEEN 1 AND 300),
  last_error text,
  last_sync_at timestamptz,
  last_full_sync_at timestamptz,
  purge_requested_at timestamptz,  -- „Alles aus Google entfernen“: der Worker löscht alle Zuordnungen in Google
  updated_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE gcal_target (
  id uuid PRIMARY KEY,
  department_id uuid UNIQUE REFERENCES department(id) ON DELETE CASCADE,
  rudel_id uuid UNIQUE REFERENCES rudel(id) ON DELETE CASCADE,
  calendar_id text NOT NULL CHECK (length(calendar_id) BETWEEN 1 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(department_id, rudel_id) = 1)
);

CREATE TABLE gcal_mapping (
  id uuid PRIMARY KEY,
  occurrence_id uuid NOT NULL,
  event_id uuid NOT NULL,
  calendar_id text NOT NULL,
  google_event_id text NOT NULL,
  content_hash text,
  synced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (occurrence_id, calendar_id)
);
CREATE INDEX ON gcal_mapping (event_id);

CREATE TABLE gcal_queue (
  id uuid PRIMARY KEY,
  not_before timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gcal_queue_due ON gcal_queue (not_before);
"""


# Sichtbarkeitsfunktionen aus dem Spike (0001): Sie kennen nur Rudel-Unterhaltungen und den Stand vor Serien,
# Fahrten und Neuigkeiten; seit 0002 nutzt sie keine Policy mehr. Entfernt, damit niemand sie arglos verwendet; es
# gelten die mengenbasierten Funktionen der RLS (`cf_visible_*`, `cf_my_conversation_ids`). Der Rückweg legt sie wieder
# so an wie 0001.
SPIKE_FUNCTIONS = ["cf_can_see_message(uuid, uuid)", "cf_can_see_commitment(uuid, uuid, uuid)",
                   "cf_can_see_event(uuid, uuid)", "cf_can_see_occurrence(uuid, uuid)",
                   "cf_can_see_event_base(uuid, uuid)", "cf_can_see_conversation(uuid, uuid)",
                   "cf_can_see_rudel(uuid, uuid)"]
SPIKE = """
CREATE FUNCTION cf_can_see_rudel(m uuid, r uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM rudel WHERE id = r AND (visibility <> 'private' OR cf_is_rudel_member(m, r))) $$;

CREATE FUNCTION cf_can_see_event_base(m uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (
    SELECT 1 FROM event ev WHERE ev.id = e AND ev.deleted_at IS NULL AND (
      ev.visibility = 'club'
      OR (ev.visibility = 'rudel' AND EXISTS (
            SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
            WHERE er.event_id = ev.id AND rm.member_id = m))
      OR (ev.visibility = 'private' AND EXISTS (
            SELECT 1 FROM event_invitee ei WHERE ei.event_id = ev.id AND ei.member_id = m))
      OR cf_is_responsible(m, ev.id)
    ))
$$;

CREATE FUNCTION cf_can_see_occurrence(m uuid, o uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (
    SELECT 1 FROM occurrence oc JOIN event ev ON ev.id = oc.event_id
    WHERE oc.id = o AND ev.deleted_at IS NULL AND (
      cf_can_see_event_base(m, oc.event_id)
      OR EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = oc.id AND c.member_id = m)
    ))
$$;

CREATE FUNCTION cf_can_see_event(m uuid, e uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cf_can_see_event_base(m, e) OR EXISTS (
    SELECT 1 FROM occurrence oc JOIN commitment c ON c.occurrence_id = oc.id
    JOIN event ev ON ev.id = oc.event_id
    WHERE oc.event_id = e AND c.member_id = m AND ev.deleted_at IS NULL)
$$;

CREATE FUNCTION cf_can_see_commitment(m uuid, c_occ uuid, c_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT c_member = m OR (
    cf_can_see_occurrence(m, c_occ) AND EXISTS (
      SELECT 1 FROM occurrence oc JOIN event ev ON ev.id = oc.event_id
      WHERE oc.id = c_occ AND (ev.participants_visibility = 'all' OR cf_is_responsible(m, ev.id))))
$$;

CREATE FUNCTION cf_can_see_conversation(m uuid, conv uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM conversation c WHERE c.id = conv AND cf_is_rudel_member(m, c.rudel_id)) $$;

CREATE FUNCTION cf_can_see_message(m uuid, msg uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM message x WHERE x.id = msg AND cf_can_see_conversation(m, x.conversation_id)) $$;
"""


MARK = "cf: EXECUTE für PUBLIC in 0029 entzogen"
DEFINER = """
  SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.prosecdef AND p.proowner = current_user::text::regrole
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                    AND d.deptype = 'e')"""
HARDEN = f"""
DO $$
DECLARE f regprocedure; r text; api boolean; worker boolean;
BEGIN
  FOR f IN {DEFINER} LOOP
    api := has_function_privilege('cf_api', f, 'EXECUTE');
    worker := has_function_privilege('cf_worker', f, 'EXECUTE');
    IF has_function_privilege('public', f, 'EXECUTE') THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
      IF obj_description(f, 'pg_proc') IS NULL THEN
        EXECUTE format('COMMENT ON FUNCTION %s IS %L', f, '{MARK}');
      END IF;
    END IF;
    FOR r IN SELECT DISTINCT x.grantee::regrole::text FROM pg_proc p, aclexplode(p.proacl) x
             WHERE p.oid = f AND x.privilege_type = 'EXECUTE' AND x.grantee <> 0 AND x.grantee <> p.proowner
               AND x.grantee NOT IN ('cf_api'::regrole, 'cf_worker'::regrole) LOOP
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %s', f, r);
    END LOOP;
    -- cf_api und cf_worker behalten genau, was sie hatten, auch wenn es bisher nur über PUBLIC kam
    IF api AND NOT has_function_privilege('cf_api', f, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_api', f);
    END IF;
    IF worker AND NOT has_function_privilege('cf_worker', f, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO cf_worker', f);
    END IF;
  END LOOP;
END $$"""
UNHARDEN = f"""
DO $$
DECLARE f regprocedure;
BEGIN
  FOR f IN {DEFINER} AND obj_description(p.oid, 'pg_proc') = '{MARK}' LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', f);
    EXECUTE format('COMMENT ON FUNCTION %s IS NULL', f);
  END LOOP;
END $$"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute("DROP FUNCTION " + ", ".join(SPIKE_FUNCTIONS))
    for t in GCAL_TABLES:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {t}_admin ON {t} TO cf_api USING (cf_is_club_admin()) "
                   "WITH CHECK (cf_is_club_admin())")
    # Wer sich schon angemeldet hat, bekommt das Onboarding nicht nachträglich
    conn = op.get_bind()
    for (m,) in conn.execute(text("SELECT DISTINCT member_id FROM session")):
        conn.execute(text("""INSERT INTO member_setting (id, member_id, onboarded_at) VALUES (:id, :m, now())
                             ON CONFLICT (member_id) DO UPDATE SET onboarded_at = now()"""),
                     {"id": uuid.uuid5(NAMESPACE, f"member_setting/{m}"), "m": m})
    op.execute(HARDEN)  # zuletzt: auch die Funktionen dieser Migration


def downgrade() -> None:
    op.execute(UNHARDEN)
    op.execute(SPIKE)
    for t in reversed(GCAL_TABLES):
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP INDEX notification_delivery_digest;
DELETE FROM notification_delivery WHERE rule_key = 'digest';
ALTER TABLE member_setting DROP COLUMN onboarded_at, DROP COLUMN digest;
""")
