"""Rudel und Abteilungen (SPEC.md § 3.3 F-RUD-01…06, § 4.2, § 6.2).

- department, club_role, member_role: Abteilungen und Vereinsrollen (Etikett und Träger von Capabilities)
- rudel: department_id, member_count (Trigger), Art `department_auto` für Abteilungs-Rudel (Abgleich folgt später)
- rudel_membership: source (manual/auto), hidden, aud_public (Zielgruppen-Spalte wie in 0003)
- rudel_join_request: Beitrittsanfragen bei Sichtbarkeit „auf Anfrage“
- rudel_capability_grant: Capabilities pro Rudel; Auswertung in cf_has_capability (Referenz: authz.py)

Sichtbarkeit der Mitgliedschaften für Nicht-Mitglieder: nur die Admins nicht privater Rudel (F-RUD-03: bei „auf
Anfrage“ sind Name, Beschreibung und Admins sichtbar). `aud_public` steht auf der Zeile, damit die Sync Streams
einen gemeinsamen Bucket statt einer Unterabfrage pro Rudel nutzen (ADR 0001, Befund 2). Die Mitgliederzahl steht
denormalisiert in rudel.member_count.

Revision ID: 0005
"""

from alembic import op

revision = "0005"
down_revision = "0004"

NEW_TABLES = ["department", "club_role", "member_role", "rudel_join_request", "rudel_capability_grant"]
CAPABILITIES = ("EVENT_CREATE", "TOPIC_CREATE", "CHANNEL_POST", "POLL_CREATE", "NEWS_POST", "MENTION_ALL")

SCHEMA = f"""
CREATE TABLE department (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  easyverein_key text,
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE club_role (
  id uuid PRIMARY KEY,
  name text NOT NULL UNIQUE,
  description text,
  show_in_profile boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE member_role (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  club_role_id uuid NOT NULL REFERENCES club_role(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, club_role_id)
);
CREATE INDEX ON member_role (club_role_id);

ALTER TABLE rudel
  ADD COLUMN department_id uuid REFERENCES department(id),
  ADD COLUMN member_count integer NOT NULL DEFAULT 0;
ALTER TABLE rudel DROP CONSTRAINT rudel_kind_check;
ALTER TABLE rudel ADD CONSTRAINT rudel_kind_check CHECK (kind IN ('normal', 'department_auto', 'all_members'));

ALTER TABLE rudel_membership
  ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto')),
  ADD COLUMN hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN aud_public boolean NOT NULL DEFAULT false;

CREATE TABLE rudel_join_request (
  id uuid PRIMARY KEY,
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  member_id uuid NOT NULL REFERENCES member(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by uuid REFERENCES member(id),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX rudel_join_request_pending ON rudel_join_request (rudel_id, member_id) WHERE status = 'pending';
CREATE INDEX ON rudel_join_request (member_id);
CREATE INDEX ON rudel_join_request (rudel_id);

CREATE TABLE rudel_capability_grant (
  id uuid PRIMARY KEY,
  rudel_id uuid NOT NULL REFERENCES rudel(id),
  capability text NOT NULL CHECK (capability IN ({", ".join(f"'{c}'" for c in CAPABILITIES)})),
  subject_type text NOT NULL CHECK (subject_type IN ('all_members', 'admins', 'role', 'member')),
  subject_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((subject_type IN ('role', 'member')) = (subject_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (rudel_id, capability, subject_type, subject_id)
);
"""

FUNCTIONS = f"""
CREATE FUNCTION cf_my_admin_rudel_ids() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT rudel_id FROM rudel_membership WHERE member_id = cf_member() AND role = 'admin' $$;

-- Capability-Auswertung (SPEC.md § 4.2, F-RUD-06). Gleiche Regeln wie authz.py:
-- nur Mitglieder eines nicht archivierten Rudels; Rudel-Admins und Vereins-Admins haben implizit alle (AK4),
-- sonst entscheidet ein passender Grant (alle Mitglieder / Rudel-Admins / Vereinsrolle / einzelne Person).
CREATE FUNCTION cf_has_capability(m uuid, r uuid, cap text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT cap IN ({", ".join(f"'{c}'" for c in CAPABILITIES)}) AND EXISTS (
    SELECT 1 FROM rudel ru
    JOIN rudel_membership rm ON rm.rudel_id = ru.id AND rm.member_id = m
    JOIN member me ON me.id = m
    WHERE ru.id = r AND ru.archived_at IS NULL AND me.status = 'active' AND (
      rm.role = 'admin' OR me.is_club_admin
      OR EXISTS (
        SELECT 1 FROM rudel_capability_grant g WHERE g.rudel_id = r AND g.capability = cap AND (
          g.subject_type = 'all_members'
          OR (g.subject_type = 'admins' AND rm.role = 'admin')
          OR (g.subject_type = 'role' AND EXISTS (
                SELECT 1 FROM member_role mr WHERE mr.member_id = m AND mr.club_role_id = g.subject_id))
          OR (g.subject_type = 'member' AND g.subject_id = m)))))
$$;

-- Standardwerte nach SPEC.md § 4.2 (Bei Anlage und im Backfill)
CREATE FUNCTION cf_default_grants(r uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  k text; vorstand uuid; trainer uuid; cap text;
BEGIN
  SELECT kind INTO k FROM rudel WHERE id = r;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT id INTO vorstand FROM club_role WHERE name = 'Vorstand';
  SELECT id INTO trainer FROM club_role WHERE name = 'Trainer:in';
  FOREACH cap IN ARRAY ARRAY[{", ".join(f"'{c}'" for c in CAPABILITIES)}] LOOP
    IF k = 'all_members' THEN
      IF vorstand IS NOT NULL THEN PERFORM cf_add_grant(r, cap, 'role', vorstand); END IF;
    ELSIF cap IN ('NEWS_POST', 'MENTION_ALL') THEN
      PERFORM cf_add_grant(r, cap, 'admins', NULL);
    ELSIF cap = 'EVENT_CREATE' AND k = 'department_auto' THEN
      PERFORM cf_add_grant(r, cap, 'admins', NULL);
      IF trainer IS NOT NULL THEN PERFORM cf_add_grant(r, cap, 'role', trainer); END IF;
    ELSE
      PERFORM cf_add_grant(r, cap, 'all_members', NULL);
    END IF;
  END LOOP;
END
$$;

CREATE FUNCTION cf_add_grant(r uuid, cap text, st text, sid uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public AS
$$
  INSERT INTO rudel_capability_grant (id, rudel_id, capability, subject_type, subject_id)
  VALUES (md5(r::text || '/' || cap || '/' || st || '/' || coalesce(sid::text, ''))::uuid, r, cap, st, sid)
  ON CONFLICT DO NOTHING
$$;

-- ---------------------------------------------------------------- Trigger

-- Zielgruppe: Admins nicht privater Rudel sind für alle Mitglieder sichtbar
CREATE FUNCTION cf_trg_membership_scope() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  NEW.aud_public := NEW.role = 'admin'
    AND EXISTS (SELECT 1 FROM rudel WHERE id = NEW.rudel_id AND visibility <> 'private');
  RETURN NEW;
END
$$;

CREATE FUNCTION cf_trg_rudel_visibility() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  UPDATE rudel_membership SET aud_public = (role = 'admin' AND NEW.visibility <> 'private')
  WHERE rudel_id = NEW.id AND aud_public IS DISTINCT FROM (role = 'admin' AND NEW.visibility <> 'private');
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_membership_count() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN UPDATE rudel SET member_count = member_count - 1 WHERE id = OLD.rudel_id; END IF;
  IF TG_OP <> 'DELETE' THEN UPDATE rudel SET member_count = member_count + 1 WHERE id = NEW.rudel_id; END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER membership_scope BEFORE INSERT OR UPDATE OF role, rudel_id ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_membership_scope();
CREATE TRIGGER rudel_visibility_scope AFTER UPDATE OF visibility ON rudel
  FOR EACH ROW WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility) EXECUTE FUNCTION cf_trg_rudel_visibility();
CREATE TRIGGER membership_count AFTER INSERT OR DELETE ON rudel_membership
  FOR EACH ROW EXECUTE FUNCTION cf_trg_membership_count();
CREATE TRIGGER membership_count_move AFTER UPDATE OF rudel_id ON rudel_membership
  FOR EACH ROW WHEN (OLD.rudel_id IS DISTINCT FROM NEW.rudel_id) EXECUTE FUNCTION cf_trg_membership_count();
"""

# Standard-Vereinsrollen (frei erweiterbar); feste IDs, damit Seeds und Tests sie wiederfinden
BACKFILL = """
INSERT INTO club_role (id, name, description) VALUES
  (md5('club_role/Vorstand')::uuid, 'Vorstand', 'Vorstand des Vereins'),
  (md5('club_role/Trainer:in')::uuid, 'Trainer:in', 'Trainerinnen und Trainer');
UPDATE rudel r SET member_count = (SELECT count(*) FROM rudel_membership WHERE rudel_id = r.id);
UPDATE rudel_membership rm SET aud_public = true
  FROM rudel r WHERE r.id = rm.rudel_id AND rm.role = 'admin' AND r.visibility <> 'private';
SELECT cf_default_grants(id) FROM rudel;
"""

NEW_POLICIES = [
    ("department", "cf_member() IS NOT NULL"),
    ("club_role", "cf_member() IS NOT NULL"),
    ("member_role", "member_id = cf_member()"),
    ("rudel_join_request", "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_admin_rudel_ids()))"),
    ("rudel_capability_grant", "rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"),
]

MEMBERSHIP_POLICY = (
    "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids())) "
    "OR (aud_public AND cf_member() IS NOT NULL)"
)
MEMBERSHIP_POLICY_OLD = "member_id = cf_member() OR rudel_id = ANY (ARRAY(SELECT cf_my_rudel_ids()))"


def policies(table: str, check: str) -> None:
    for action in ("select", "update", "delete"):
        op.execute(f"DROP POLICY IF EXISTS {table}_{action} ON {table}")
    op.execute(f"CREATE POLICY {table}_select ON {table} FOR SELECT TO cf_api USING ({check})")
    op.execute(f"CREATE POLICY {table}_update ON {table} FOR UPDATE TO cf_api USING ({check}) WITH CHECK (true)")
    op.execute(f"CREATE POLICY {table}_delete ON {table} FOR DELETE TO cf_api USING ({check})")


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(BACKFILL)
    for table, check in NEW_POLICIES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        policies(table, check)
        op.execute(f"CREATE POLICY {table}_insert ON {table} FOR INSERT TO cf_api WITH CHECK (true)")
    policies("rudel_membership", MEMBERSHIP_POLICY)
    op.execute(f"ALTER PUBLICATION powersync ADD TABLE {', '.join(NEW_TABLES)}")


def downgrade() -> None:
    policies("rudel_membership", MEMBERSHIP_POLICY_OLD)
    for t in ("membership_scope", "membership_count", "membership_count_move"):
        op.execute(f"DROP TRIGGER {t} ON rudel_membership")
    op.execute("DROP TRIGGER rudel_visibility_scope ON rudel")
    op.execute("""
ALTER TABLE rudel_membership DROP COLUMN source, DROP COLUMN hidden, DROP COLUMN aud_public;
UPDATE rudel SET kind = 'normal' WHERE kind = 'department_auto';
ALTER TABLE rudel DROP CONSTRAINT rudel_kind_check;
ALTER TABLE rudel ADD CONSTRAINT rudel_kind_check CHECK (kind IN ('normal', 'all_members'));
ALTER TABLE rudel DROP COLUMN department_id, DROP COLUMN member_count;
""")
    for t in reversed(NEW_TABLES):  # entfernt die Tabellen auch aus der Publication
        op.execute(f"DROP TABLE {t}")
    op.execute("""
DROP FUNCTION cf_trg_membership_scope(), cf_trg_rudel_visibility(), cf_trg_membership_count(),
  cf_default_grants(uuid), cf_add_grant(uuid, text, text, uuid), cf_has_capability(uuid, uuid, text),
  cf_my_admin_rudel_ids();
""")
