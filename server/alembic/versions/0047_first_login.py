"""Mitglieder erst nach der ersten Anmeldung zeigen (Vereinseinstellung `members.hidden_until_login`).

- `member.first_login_at`: erste Sitzung (gesetzt über `cf_note_login` in `auth.create_session`, nur der erste
  Zeitpunkt). Nachgetragen aus Sitzungen, Anmeldungen, Commands und bestätigten Verhaltensregeln; Sitzungen älter als 90
  Tage sind schon gelöscht, deshalb bleibt die Einstellung standardmäßig aus.
- `member.listed`: für andere sichtbar = aktiv und (angemeldet oder Einstellung aus). Pflegt ein Trigger, auch für alle
  Personen, wenn sich die Einstellung ändert. Streams können keine Einstellung lesen; sie filtern auf diese Spalte.
- `rudel_membership.member_listed`: Kopie davon, damit Mitgliedschaften nie angemeldeter Personen weder in den Gruppen
  anderer erscheinen noch in `rudel.member_count` zählen. Die eigene Mitgliedschaft kommt weiter über den Stream
  `memberships_own`.
- Projektionen `sync_member_public` und `sync_member_rudel_field` folgen `listed` statt `status` (Stand 0009).

Revision ID: 0047
"""

from alembic import op

revision = "0047"
down_revision = "0046"

SCHEMA = """
ALTER TABLE member ADD COLUMN first_login_at timestamptz, ADD COLUMN listed boolean NOT NULL DEFAULT true;
GRANT SELECT (first_login_at, listed) ON member TO cf_api;
ALTER TABLE rudel_membership ADD COLUMN member_listed boolean NOT NULL DEFAULT true;
"""

FUNCTIONS = """
CREATE FUNCTION cf_hidden_until_login() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce((SELECT (value->>'hidden_until_login')::boolean FROM club_setting WHERE key = 'members'), false)
$$;
REVOKE ALL ON FUNCTION cf_hidden_until_login() FROM PUBLIC, cf_api, cf_worker;

-- Einziger Weg für die API (ohne Mitglieds-Kontext beim Anmelden, cf_api darf die Spalte nicht schreiben)
CREATE FUNCTION cf_note_login(p_member uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE member SET first_login_at = now() WHERE id = p_member AND first_login_at IS NULL
$$;
REVOKE ALL ON FUNCTION cf_note_login(uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_note_login(uuid) TO cf_api;

CREATE FUNCTION cf_trg_member_listed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.listed := NEW.status = 'active' AND (NEW.first_login_at IS NOT NULL OR NOT cf_hidden_until_login());
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_member_listed_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE rudel_membership SET member_listed = NEW.listed WHERE member_id = NEW.id AND member_listed <> NEW.listed;
  PERFORM cf_refresh_member(NEW.id);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_membership_listed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.member_listed := coalesce((SELECT listed FROM member WHERE id = NEW.member_id), false);
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_members_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF coalesce(NEW.key, OLD.key) = 'members' THEN
    UPDATE member SET listed = (status = 'active' AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()))
    WHERE listed IS DISTINCT FROM (status = 'active' AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()));
  END IF;
  RETURN NULL;
END
$$;

-- Stand 0005; zählt nur Mitgliedschaften, die andere sehen
CREATE OR REPLACE FUNCTION cf_trg_membership_count() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF TG_OP <> 'INSERT' AND OLD.member_listed THEN
    UPDATE rudel SET member_count = member_count - 1 WHERE id = OLD.rudel_id;
  END IF;
  IF TG_OP <> 'DELETE' AND NEW.member_listed THEN
    UPDATE rudel SET member_count = member_count + 1 WHERE id = NEW.rudel_id;
  END IF;
  RETURN NULL;
END
$$;

-- Stand 0009; `listed` statt `status = 'active'`
CREATE OR REPLACE FUNCTION cf_refresh_member_public(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NOT coalesce((SELECT listed FROM member WHERE id = p_member), false) THEN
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

CREATE OR REPLACE FUNCTION cf_refresh_member_rudel_fields(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  v_fields jsonb := cf_profile_fields(p_member, 'my_rudel');
BEGIN
  IF v_fields = '{}'::jsonb OR NOT coalesce((SELECT listed FROM member WHERE id = p_member), false) THEN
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

-- nur Trigger rufen diese Funktionen
REVOKE ALL ON FUNCTION cf_trg_member_listed(), cf_trg_member_listed_changed(), cf_trg_membership_listed(),
  cf_trg_members_setting() FROM PUBLIC, cf_api, cf_worker;

CREATE TRIGGER member_listed BEFORE INSERT OR UPDATE OF status, first_login_at ON member
  FOR EACH ROW EXECUTE FUNCTION cf_trg_member_listed();
-- nicht `UPDATE OF listed`: Spaltentrigger sehen Änderungen eines BEFORE-Triggers nicht
CREATE TRIGGER member_listed_changed AFTER UPDATE OF status, first_login_at, listed ON member
  FOR EACH ROW WHEN (OLD.listed IS DISTINCT FROM NEW.listed) EXECUTE FUNCTION cf_trg_member_listed_changed();
CREATE TRIGGER membership_listed BEFORE INSERT ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_membership_listed();
CREATE TRIGGER membership_count_listed AFTER UPDATE OF member_listed ON rudel_membership
  FOR EACH ROW WHEN (OLD.member_listed IS DISTINCT FROM NEW.member_listed)
  EXECUTE FUNCTION cf_trg_membership_count();
CREATE TRIGGER members_setting AFTER INSERT OR UPDATE OR DELETE ON club_setting
  FOR EACH ROW EXECUTE FUNCTION cf_trg_members_setting();
"""

# Erste Anmeldung nachtragen; `listed` ergibt sich danach aus dem Trigger (Einstellung ist noch nirgends gesetzt)
BACKFILL = """
UPDATE member m SET first_login_at = x.at FROM (
  SELECT member_id, min(at) AS at FROM (
    SELECT member_id, created_at AS at FROM session
    UNION ALL SELECT member_id, created_at FROM member_identity WHERE origin = 'login'
    UNION ALL SELECT member_id, created_at FROM command_log
    UNION ALL SELECT member_id, accepted_at FROM rules_acceptance
  ) a GROUP BY member_id
) x WHERE x.member_id = m.id;
UPDATE member SET listed = (status = 'active' AND (first_login_at IS NOT NULL OR NOT cf_hidden_until_login()));
UPDATE rudel_membership rm SET member_listed = m.listed FROM member m WHERE m.id = rm.member_id;
UPDATE rudel r SET member_count = (SELECT count(*) FROM rudel_membership WHERE rudel_id = r.id AND member_listed);
"""

MEMBERSHIP_POLICY_OLD = (
    "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) "
    "OR (aud_public AND cf_member() IS NOT NULL)"
)
MEMBERSHIP_POLICY = (
    "member_id = cf_member() OR (member_listed AND (rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) "
    "OR (aud_public AND cf_member() IS NOT NULL)))"
)


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(BACKFILL)
    op.execute(f"ALTER POLICY rudel_membership_select ON rudel_membership USING ({MEMBERSHIP_POLICY})")


def downgrade() -> None:
    op.execute(f"ALTER POLICY rudel_membership_select ON rudel_membership USING ({MEMBERSHIP_POLICY_OLD})")
    op.execute("""
DROP TRIGGER members_setting ON club_setting;
DROP TRIGGER membership_count_listed ON rudel_membership;
DROP TRIGGER membership_listed ON rudel_membership;
DROP TRIGGER member_listed_changed ON member;
DROP TRIGGER member_listed ON member;
DROP FUNCTION cf_trg_members_setting(), cf_trg_membership_listed(), cf_trg_member_listed_changed(),
  cf_trg_member_listed(), cf_note_login(uuid), cf_hidden_until_login();
""")
    op.execute("""
CREATE OR REPLACE FUNCTION cf_trg_membership_count() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN UPDATE rudel SET member_count = member_count - 1 WHERE id = OLD.rudel_id; END IF;
  IF TG_OP <> 'DELETE' THEN UPDATE rudel SET member_count = member_count + 1 WHERE id = NEW.rudel_id; END IF;
  RETURN NULL;
END
$$;
""")
    for fn, cond in (("cf_refresh_member_public", "listed"), ("cf_refresh_member_rudel_fields", "listed")):
        op.execute(f"""
DO $$
DECLARE d text := pg_get_functiondef('{fn}(uuid)'::regprocedure);
BEGIN
  EXECUTE replace(d, 'SELECT {cond} FROM member WHERE id = p_member',
                  'SELECT status = ''active'' FROM member WHERE id = p_member');
END $$""")
    op.execute("ALTER TABLE rudel_membership DROP COLUMN member_listed")
    op.execute("ALTER TABLE member DROP COLUMN listed, DROP COLUMN first_login_at")
    op.execute("UPDATE rudel r SET member_count = (SELECT count(*) FROM rudel_membership WHERE rudel_id = r.id)")
