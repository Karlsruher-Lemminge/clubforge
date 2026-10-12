"""Verzeichnis und Profil (SPEC.md § 3.2 F-MEM-01…05, § 6.2, SPEC-v2 § 2.3).

- member.joined_year, member_department: Eintrittsjahr und Abteilungen kommen aus easyVerein (F-MEM-05); die Abteilungen
  einer Person werden beim Backfill aus ihren Abteilungs-Rudeln (`department_auto`) abgeleitet.
- member_profile_field: optionale Profilfelder mit Freigabe pro Feld (F-MEM-03). Die Rohtabelle geht nur an die Person
  selbst (Stream `me`); alle anderen bekommen Projektionen.
- consent_log: Nachweis jeder Änderung einer Freigabe (F-MEM-03 AK4). Ein Trigger schreibt ihn, damit jeder Schreibweg
  protokolliert wird; er steht in derselben Transaktion wie die Änderung. Für `cf_api` nur lesbar, und nur die eigenen
  Zeilen; Vereins-Admins lesen ihn online über `cf_consent_log_admin`.
- sync_member_public: eine Zeile pro aktivem Mitglied (Stream `profiles_public`, ein gemeinsamer Bucket). Ausgetretene
  haben keine Zeile (F-MEM-01 AK3). `rudel_ids` nennt nur offene Rudel (`visibility = 'open'`); gemeinsame private Rudel
  kennt das Gerät aus den Mitgliedschaften der eigenen Rudel. `fields` enthält nur Felder mit Freigabe `members`.
- sync_member_rudel_field: Felder mit Freigabe `my_rudel`, eine Zeile pro (Rudel, Mitglied) mit `rudel_id` auf der Zeile
  (Bucket pro Rudel, ADR 0001 Befund 2). „Meine Rudel“ zählt Rudel der Art `all_members` und archivierte Rudel nicht,
  sonst wäre die Stufe mit „alle Mitglieder“ identisch (alle sind im Rudel „Alle Mitglieder“).
- Pflege per Trigger (SECURITY DEFINER) über `cf_refresh_member`, das beide Projektionen für eine Person neu berechnet
  und nur ändert, was sich unterscheidet (kein unnötiger Replikationsverkehr).

Revision ID: 0009
"""

from alembic import op

revision = "0009"
down_revision = "0008"

NEW_SYNC_TABLES = ["member_profile_field", "consent_log", "sync_member_public", "sync_member_rudel_field"]
FIELDS = ("phone", "contact_email", "birthday", "city", "strava", "instagram", "about", "disciplines")
VISIBILITIES = ("nobody", "members", "my_rudel")

SCHEMA = f"""
ALTER TABLE member ADD COLUMN joined_year smallint;

CREATE TABLE member_department (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  department_id uuid NOT NULL REFERENCES department(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, department_id)
);
CREATE INDEX ON member_department (department_id);

CREATE TABLE member_profile_field (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  field text NOT NULL CHECK (field IN ({", ".join(f"'{f}'" for f in FIELDS)})),
  value jsonb NOT NULL,
  visibility text NOT NULL DEFAULT 'nobody' CHECK (visibility IN ({", ".join(f"'{v}'" for v in VISIBILITIES)})),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, field)
);

CREATE TABLE consent_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES member(id),
  field text NOT NULL,
  old_visibility text NOT NULL,
  new_visibility text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON consent_log (member_id, at);

CREATE TABLE sync_member_public (
  id uuid PRIMARY KEY REFERENCES member(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  first_name text NOT NULL,
  last_name text NOT NULL,
  avatar_color text,
  joined_year smallint,
  department_ids jsonb NOT NULL DEFAULT '[]',
  role_ids jsonb NOT NULL DEFAULT '[]',
  rudel_ids jsonb NOT NULL DEFAULT '[]',
  fields jsonb NOT NULL DEFAULT '{{}}',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sync_member_rudel_field (
  id uuid PRIMARY KEY,
  rudel_id uuid NOT NULL REFERENCES rudel(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  fields jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rudel_id, member_id)
);
CREATE INDEX ON sync_member_rudel_field (member_id);
"""

FUNCTIONS = """
-- Felder einer Person mit genau dieser Freigabe als {feld: wert}. Beim Geburtstag mit „nur Tag und Monat“ verlässt das
-- Jahr den Server nicht (F-MEM-03 AK1).
CREATE FUNCTION cf_profile_fields(p_member uuid, p_visibility text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT coalesce(jsonb_object_agg(field,
           CASE WHEN field = 'birthday' AND coalesce((value ->> 'day_month_only')::boolean, false)
                THEN value - 'year' ELSE value END), '{}'::jsonb)
  FROM member_profile_field WHERE member_id = p_member AND visibility = p_visibility
$$;

-- Rudel, die für „nur meine Rudel“ und das Verzeichnis zählen: weder „Alle Mitglieder“ noch archiviert
CREATE FUNCTION cf_refresh_member_public(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NOT coalesce((SELECT status = 'active' FROM member WHERE id = p_member), false) THEN
    DELETE FROM sync_member_public WHERE id = p_member;
    RETURN;
  END IF;
  INSERT INTO sync_member_public AS p
    (id, display_name, first_name, last_name, avatar_color, joined_year, department_ids, role_ids, rudel_ids, fields)
  SELECT m.id, m.display_name, m.first_name, m.last_name, m.avatar_color, m.joined_year,
    coalesce((SELECT jsonb_agg(md.department_id ORDER BY md.department_id)
              FROM member_department md WHERE md.member_id = m.id), '[]'),
    coalesce((SELECT jsonb_agg(mr.club_role_id ORDER BY mr.club_role_id)
              FROM member_role mr JOIN club_role cr ON cr.id = mr.club_role_id
              WHERE mr.member_id = m.id AND cr.show_in_profile), '[]'),
    coalesce((SELECT jsonb_agg(r.id ORDER BY r.id)
              FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
              WHERE rm.member_id = m.id AND r.visibility = 'open' AND r.kind <> 'all_members'
                AND r.archived_at IS NULL), '[]'),
    cf_profile_fields(m.id, 'members')
  FROM member m WHERE m.id = p_member
  ON CONFLICT (id) DO UPDATE SET
    display_name = excluded.display_name, first_name = excluded.first_name, last_name = excluded.last_name,
    avatar_color = excluded.avatar_color, joined_year = excluded.joined_year,
    department_ids = excluded.department_ids, role_ids = excluded.role_ids, rudel_ids = excluded.rudel_ids,
    fields = excluded.fields, updated_at = now()
  WHERE (p.display_name, p.first_name, p.last_name, p.avatar_color, p.joined_year,
         p.department_ids, p.role_ids, p.rudel_ids, p.fields)
    IS DISTINCT FROM (excluded.display_name, excluded.first_name, excluded.last_name, excluded.avatar_color,
         excluded.joined_year, excluded.department_ids, excluded.role_ids, excluded.rudel_ids, excluded.fields);
END
$$;

CREATE FUNCTION cf_refresh_member_rudel_fields(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_fields jsonb := cf_profile_fields(p_member, 'my_rudel');
BEGIN
  IF v_fields = '{}'::jsonb OR NOT coalesce((SELECT status = 'active' FROM member WHERE id = p_member), false) THEN
    DELETE FROM sync_member_rudel_field WHERE member_id = p_member;
    RETURN;
  END IF;
  DELETE FROM sync_member_rudel_field f WHERE f.member_id = p_member AND NOT EXISTS (
    SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
    WHERE rm.member_id = p_member AND rm.rudel_id = f.rudel_id AND r.kind <> 'all_members' AND r.archived_at IS NULL);
  INSERT INTO sync_member_rudel_field AS f (id, rudel_id, member_id, fields)
  SELECT md5('sync_member_rudel_field/' || r.id || '/' || p_member)::uuid, r.id, p_member, v_fields
  FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
  WHERE rm.member_id = p_member AND r.kind <> 'all_members' AND r.archived_at IS NULL
  ON CONFLICT (id) DO UPDATE SET fields = excluded.fields, updated_at = now()
  WHERE f.fields IS DISTINCT FROM excluded.fields;
END
$$;

CREATE FUNCTION cf_refresh_member(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_member_public(p_member);
  PERFORM cf_refresh_member_rudel_fields(p_member);
END
$$;

-- Trigger auf Tabellen mit member_id
CREATE FUNCTION cf_trg_refresh_by_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN PERFORM cf_refresh_member(OLD.member_id); RETURN NULL; END IF;
  PERFORM cf_refresh_member(NEW.member_id);
  IF TG_OP = 'UPDATE' AND OLD.member_id IS DISTINCT FROM NEW.member_id THEN
    PERFORM cf_refresh_member(OLD.member_id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_refresh_member_row() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_member(NEW.id);
  RETURN NULL;
END
$$;

-- Vereinsrolle zeigen/verbergen: alle Träger neu berechnen
CREATE FUNCTION cf_trg_refresh_club_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_member_public(member_id) FROM member_role WHERE club_role_id = NEW.id;
  RETURN NULL;
END
$$;

-- Sichtbarkeit, Art oder Archivierung eines Rudels geändert: alle Mitglieder neu berechnen
CREATE FUNCTION cf_trg_refresh_rudel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  PERFORM cf_refresh_member(member_id) FROM rudel_membership WHERE rudel_id = NEW.id;
  RETURN NULL;
END
$$;

-- Nachweis der Einwilligung (F-MEM-03 AK4): fehlt ein Feld, gilt „niemand“
CREATE FUNCTION cf_trg_consent_log() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  v_old text := CASE WHEN TG_OP = 'INSERT' THEN 'nobody' ELSE OLD.visibility END;
  v_new text := CASE WHEN TG_OP = 'DELETE' THEN 'nobody' ELSE NEW.visibility END;
BEGIN
  IF v_old IS DISTINCT FROM v_new THEN
    INSERT INTO consent_log (member_id, field, old_visibility, new_visibility)
    VALUES (coalesce(NEW.member_id, OLD.member_id), coalesce(NEW.field, OLD.field), v_old, v_new);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_i_am_club_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM member WHERE id = cf_member() AND is_club_admin AND status = 'active') $$;

-- Einwilligungsnachweis einer Person für Vereins-Admins (REST); die RLS von consent_log zeigt nur die eigenen Zeilen
CREATE FUNCTION cf_consent_log_admin(p_member uuid) RETURNS SETOF consent_log
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT * FROM consent_log WHERE member_id = p_member AND cf_i_am_club_admin() ORDER BY at DESC, id $$;
"""

TRIGGERS = """
CREATE TRIGGER profile_member AFTER INSERT OR UPDATE OF display_name, first_name, last_name, avatar_color, status,
  joined_year ON member FOR EACH ROW EXECUTE FUNCTION cf_trg_refresh_member_row();
CREATE TRIGGER profile_department AFTER INSERT OR UPDATE OR DELETE ON member_department
  FOR EACH ROW EXECUTE FUNCTION cf_trg_refresh_by_member();
CREATE TRIGGER profile_role AFTER INSERT OR UPDATE OR DELETE ON member_role
  FOR EACH ROW EXECUTE FUNCTION cf_trg_refresh_by_member();
CREATE TRIGGER profile_field AFTER INSERT OR UPDATE OR DELETE ON member_profile_field
  FOR EACH ROW EXECUTE FUNCTION cf_trg_refresh_by_member();
CREATE TRIGGER profile_membership AFTER INSERT OR UPDATE OF rudel_id OR DELETE ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_refresh_by_member();
CREATE TRIGGER profile_club_role AFTER UPDATE OF show_in_profile ON club_role
  FOR EACH ROW WHEN (OLD.show_in_profile IS DISTINCT FROM NEW.show_in_profile)
  EXECUTE FUNCTION cf_trg_refresh_club_role();
CREATE TRIGGER profile_rudel AFTER UPDATE OF visibility, kind, archived_at ON rudel
  FOR EACH ROW WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility OR OLD.kind IS DISTINCT FROM NEW.kind
                     OR (OLD.archived_at IS NULL) IS DISTINCT FROM (NEW.archived_at IS NULL))
  EXECUTE FUNCTION cf_trg_refresh_rudel();
CREATE TRIGGER profile_consent AFTER INSERT OR UPDATE OF visibility OR DELETE ON member_profile_field
  FOR EACH ROW EXECUTE FUNCTION cf_trg_consent_log();
"""

# Abteilungen aus den Abteilungs-Rudeln ableiten (easyVerein-Spiegel, SPEC.md § 8); dann die Projektionen füllen
BACKFILL = """
INSERT INTO member_department (id, member_id, department_id)
SELECT DISTINCT md5('member_department/' || rm.member_id || '/' || r.department_id)::uuid, rm.member_id, r.department_id
FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
WHERE r.kind = 'department_auto' AND r.department_id IS NOT NULL
ON CONFLICT DO NOTHING;
SELECT cf_refresh_member(id) FROM member;
"""

POLICIES = [
    ("member_department", "cf_member() IS NOT NULL"),
    ("sync_member_public", "cf_member() IS NOT NULL"),
    ("sync_member_rudel_field", "rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
    ("consent_log", "member_id = cf_member()"),
]
OWN_ROWS = "member_id = cf_member()"

FUNCTION_SIGNATURES = [
    "cf_i_am_club_admin()", "cf_trg_consent_log()", "cf_trg_refresh_rudel()", "cf_trg_refresh_club_role()",
    "cf_trg_refresh_member_row()", "cf_trg_refresh_by_member()", "cf_refresh_member(uuid)",
    "cf_refresh_member_rudel_fields(uuid)", "cf_refresh_member_public(uuid)", "cf_profile_fields(uuid, text)",
]


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(BACKFILL)
    op.execute(TRIGGERS)
    for table, check in POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
    # Schreiben nur über Commands: eigene Zeilen, mit Prüfung auch beim Einfügen und Ändern
    t = "member_profile_field"
    op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    op.execute(f"CREATE POLICY {t}_select ON {t} FOR SELECT TO cf_api USING ({OWN_ROWS})")
    op.execute(f"CREATE POLICY {t}_insert ON {t} FOR INSERT TO cf_api WITH CHECK ({OWN_ROWS})")
    op.execute(f"CREATE POLICY {t}_update ON {t} FOR UPDATE TO cf_api USING ({OWN_ROWS}) WITH CHECK ({OWN_ROWS})")
    op.execute(f"CREATE POLICY {t}_delete ON {t} FOR DELETE TO cf_api USING ({OWN_ROWS})")
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_SYNC_TABLES)}")


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_consent_log_admin(uuid)")  # hängt am Zeilentyp von consent_log
    for trg, table in (("profile_member", "member"), ("profile_role", "member_role"),
                       ("profile_membership", "rudel_membership"), ("profile_club_role", "club_role"),
                       ("profile_rudel", "rudel")):
        op.execute(f"DROP TRIGGER {trg} ON {table}")
    for t in ("sync_member_rudel_field", "sync_member_public", "consent_log", "member_profile_field",
              "member_department"):  # entfernt die Tabellen auch aus der Publication, samt eigener Trigger
        op.execute(f"DROP TABLE {t}")
    op.execute(f"DROP FUNCTION {', '.join(FUNCTION_SIGNATURES)}")
    op.execute("ALTER TABLE member DROP COLUMN joined_year")
