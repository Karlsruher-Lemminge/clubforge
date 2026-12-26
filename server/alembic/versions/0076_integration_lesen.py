"""Integrations-API liest einen einzelnen Termin, Mitglieder einer Gruppe und Neuigkeiten (docs/api/integration.md).

- `cf_integration_occurrence_start`: nur der Beginn eines sichtbaren Einzeltermins. Den Rest liest die API über
  dieselben Funktionen wie die Liste (`cf_integration_occurrences`), damit es eine Regel bleibt.
- `cf_integration_group_members`: wer zu einer nicht privaten Gruppe gehört; verlangt `groups:read` und `members:read`
  und nennt nur, wen das Konto auch über `/members` liest.
- `cf_integration_news`: veröffentlichte Neuigkeiten mit Text, eigenes Recht `news:read:text`. Ohne die verfassende
  Person; ging sie auch an private Gruppen, steht nur das übrige Ziel da.
- `cf_integration_attendance`: wer beim Termin war, nur für Plugins und nur Personen, die genau dem zugestimmt haben
  (`attendance:read`). Wer in Frage kommt, sagt `cf_integration_agreed`, dieselbe Regel wie für die Zusagen (0066).
- `webhook_delivery.again`: Ein Admin hat die Zustellung erneut angestoßen. Dann baut der Worker die Nutzdaten neu,
  denn seit damals kann das Konto den Termin verloren haben.
- Ereignisse `MemberListed` und `MemberUnlisted`: jemand erscheint in der Mitgliederliste (`member.listed`) oder
  verschwindet daraus. Ein Trigger schreibt sie, weil der Abgleich, die erste Anmeldung, das gelöschte App-Konto und die
  Einstellung `members.hidden_until_login` die Spalte ändern. `MemberProvisioned` taugt dafür nicht: Es verriete, wer
  sich noch nie angemeldet hat.
- `service_change`: dieselben Meldungen wie die Webhooks, zum Abholen über `GET /changes`. Geschrieben vom Consumer
  `webhooks`, weil nur er alle Sichtbarkeitsregeln anwenden kann; `seq` ist lückenlos lesbar, weil er allein schreibt.
  `service_account.changes_at` ist der letzte Abruf (NULL: es wird nichts mitgeschrieben), `changes_dropped` die Stelle,
  bis zu der etwas fehlt: Ein älterer Cursor bekommt 410 statt einer stillen Lücke.
- `cf_plugin_record_count`: wie viele Einträge eine Sammlung hat, nur für Vereins-Admins. Die Ausfuhr sagt damit, wie
  viele fehlen, weil die Person sie nicht lesen darf.
- `plugin.assistant`: Assistenten (MCP) dürfen die Werkzeuge des Plugins benutzen. `cf_plugin_assistants` nennt sie
  allen, denn `plugin` selbst lesen nur Vereins-Admins.
- `plugin.update_*`: ob täglich nach einer neuen Fassung gesucht wird und was zuletzt gefunden wurde.
- `plugin_schedule_run`: welche feste Zeit aus dem Manifest (`schedule`) zuletzt dran war, nur für den Worker.

Revision ID: 0076
"""

from alembic import op

revision = "0076"
down_revision = "0074"

FUNCTIONS = """
CREATE FUNCTION cf_integration_occurrence_start(p_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT o.start_at FROM occurrence o JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'events:read' = ANY (a.scopes)
  WHERE o.id = p_id AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id)
$$;

CREATE FUNCTION cf_integration_group_members(p_rudel uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id FROM cf_integration_groups() g
  JOIN rudel_membership rm ON rm.rudel_id = g.id JOIN cf_integration_members() m ON m.id = rm.member_id
  WHERE g.id = p_rudel ORDER BY m.id
$$;

CREATE FUNCTION cf_integration_news(p_before timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (id uuid, title text, body text, audience text, rudel_ids jsonb, important boolean,
               published_at timestamptz, edited_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT n.id, n.title, n.body, n.audience, cf_integration_public_rudel(n.aud_rudel), n.important, n.published_at,
         n.edited_at
  FROM news_post n
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'news:read:text' = ANY (a.scopes)
  WHERE n.published AND cf_integration_audience_ok(n.aud_club, n.aud_rudel, a.rudel_id)
    AND (p_before IS NULL OR (n.published_at, n.id) < (p_before, p_before_id))
  ORDER BY n.published_at DESC, n.id DESC LIMIT p_limit
$$;

CREATE FUNCTION cf_plugin_assistants() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT id FROM plugin WHERE assistant AND status = 'enabled'
$$;

CREATE FUNCTION cf_plugin_record_count(p_plugin uuid, p_collection text) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT (SELECT count(*) FROM plugin_record r WHERE r.plugin_id = p.id AND r.collection = p_collection)
       + (SELECT count(*) FROM extension_record x
          WHERE x.namespace = p.slug AND x.type = p_collection AND x.deleted_at IS NULL)
  FROM plugin p WHERE p.id = p_plugin AND cf_is_club_admin()
$$;
"""

OLD_WHO = """
    SELECT m.id FROM plugin p JOIN service_account a ON a.id = p.account_id
    JOIN member m ON m.listed AND cf_may_use('plugin', p.id, m.id)
     AND cf_plugin_consent(p.id, m.id, 'identity', false) AND cf_plugin_consent(p.id, m.id, {scope}, true)
    WHERE a.id = cf_integration() AND a.disabled_at IS NULL AND p.status = 'enabled'
      AND {scope} = ANY (a.scopes) AND {scope} = ANY (p.scopes)
      AND EXISTS (SELECT 1 FROM plugin_group g JOIN rudel r ON r.id = g.rudel_id
                  JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = m.id
                  WHERE g.plugin_id = p.id AND r.visibility <> 'private' AND r.archived_at IS NULL)"""

AGREED = f"""
CREATE FUNCTION cf_integration_agreed(p_scope text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$${OLD_WHO.format(scope="p_scope")}
$$;

CREATE FUNCTION cf_integration_attendance(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, occurrence_id uuid, event_id uuid, start_at timestamptz, member_id uuid, present boolean,
               updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH who AS MATERIALIZED (SELECT cf_integration_agreed('attendance:read') AS id)
  SELECT t.id, t.occurrence_id, x.event_id, x.start_at, t.member_id, t.present, t.updated_at
  FROM cf_integration_occurrences(p_from, p_to) x
  JOIN cf_integration_occurrence_details(p_from, p_to) d ON d.id = x.id AND NOT d.restricted
  JOIN attendance t ON t.occurrence_id = x.id JOIN who ON who.id = t.member_id
$$;
"""


def commitments(who: str) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_integration_commitments(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, occurrence_id uuid, event_id uuid, start_at timestamptz, member_id uuid, status text,
               updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH who AS MATERIALIZED ({who})
  SELECT c.id, c.occurrence_id, x.event_id, x.start_at, c.member_id, c.status, c.updated_at
  FROM cf_integration_occurrences(p_from, p_to) x
  JOIN cf_integration_occurrence_details(p_from, p_to) d ON d.id = x.id AND NOT d.restricted
  JOIN commitment c ON c.occurrence_id = x.id JOIN who ON who.id = c.member_id
$$;
"""


# `id` ist UUIDv7 wie in outbox.emit: die Aufbewahrung (lifecycle.retention) rechnet mit der Zeit darin
LISTED = """
CREATE FUNCTION cf_trg_member_listed_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  INSERT INTO domain_event (id, type, aggregate_type, aggregate_id, payload)
  VALUES (encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
            PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3) FROM 1 FOR 6),
            52, 1), 53, 1), 'hex')::uuid,
          CASE WHEN NEW.listed THEN 'MemberListed' ELSE 'MemberUnlisted' END, 'member', NEW.id, '{}');
  PERFORM pg_notify('cf_outbox', '');
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_member_listed_event() FROM PUBLIC, cf_api, cf_worker;
CREATE TRIGGER member_listed_event_new AFTER INSERT ON member
  FOR EACH ROW WHEN (NEW.listed) EXECUTE FUNCTION cf_trg_member_listed_event();
CREATE TRIGGER member_listed_event AFTER UPDATE ON member
  FOR EACH ROW WHEN (OLD.listed IS DISTINCT FROM NEW.listed) EXECUTE FUNCTION cf_trg_member_listed_event();
"""

CHANGES = """
ALTER TABLE service_account ADD COLUMN changes_at timestamptz, ADD COLUMN changes_dropped bigint NOT NULL DEFAULT 0;
CREATE TABLE service_change (
  seq bigserial PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES service_account(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, event_id)
);
CREATE INDEX ON service_change (account_id, seq);
CREATE INDEX ON service_change (created_at);
ALTER TABLE service_change ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON service_change FROM cf_api;

-- Ohne `p_after` beginnt die Liste jetzt. `gone`: Der Cursor liegt vor einer Lücke
CREATE FUNCTION cf_integration_changes(p_after bigint, p_limit integer)
RETURNS TABLE (seq bigint, event_type text, payload jsonb, gone boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE a service_account; pos bigint;
BEGIN
  SELECT * INTO a FROM service_account WHERE id = cf_integration() AND disabled_at IS NULL;
  IF a.id IS NULL THEN RETURN; END IF;
  SELECT greatest(a.changes_dropped, coalesce(max(c.seq), 0)) INTO pos FROM service_change c WHERE c.account_id = a.id;
  IF p_after IS NOT NULL AND (a.changes_at IS NULL OR p_after < a.changes_dropped OR p_after > pos) THEN
    RETURN QUERY SELECT 0::bigint, NULL::text, NULL::jsonb, true;
    RETURN;
  END IF;
  IF a.changes_at IS NULL OR a.changes_at < now() - interval '1 hour' THEN
    UPDATE service_account SET changes_at = now() WHERE id = a.id;
  END IF;
  IF p_after IS NULL THEN
    RETURN QUERY SELECT pos, NULL::text, NULL::jsonb, false;
  ELSE
    RETURN QUERY SELECT c.seq, c.event_type, c.payload, false FROM service_change c
                 WHERE c.account_id = a.id AND c.seq > p_after ORDER BY c.seq LIMIT p_limit;
  END IF;
END
$$;

-- Andere Gruppe oder ganzer Verein: Was für den alten Zuschnitt gesammelt wurde, gehört nicht mehr dazu
CREATE FUNCTION cf_trg_service_changes_reset() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  SELECT greatest(NEW.changes_dropped, coalesce(max(seq), 0)) INTO NEW.changes_dropped
  FROM service_change WHERE account_id = NEW.id;
  DELETE FROM service_change WHERE account_id = NEW.id;
  NEW.changes_at := NULL;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_service_changes_reset() FROM PUBLIC, cf_api, cf_worker;
CREATE TRIGGER service_changes_reset BEFORE UPDATE ON service_account
  FOR EACH ROW WHEN (OLD.rudel_id IS DISTINCT FROM NEW.rudel_id) EXECUTE FUNCTION cf_trg_service_changes_reset();
"""

SCHEDULE = """
CREATE TABLE plugin_schedule_run (
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  schedule_id text NOT NULL,
  plan text NOT NULL,
  due_at timestamptz NOT NULL,
  PRIMARY KEY (plugin_id, schedule_id)
);
ALTER TABLE plugin_schedule_run ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_schedule_run FROM cf_api;
"""

# Stand 0054: Rechte, mit denen ein Plugin nur in freigegebenen Gruppen arbeitet; neu `attendance:read`
GROUP_SCOPES = ("commitments:read", "events:write", "news:write", "chat:write", "chat:mentions")


def groups_bound(scopes: tuple[str, ...]) -> str:
    return f"""
CREATE OR REPLACE FUNCTION cf_trg_plugin_groups_bound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.groups_bound := NEW.groups_bound OR EXISTS (SELECT 1 FROM plugin_group WHERE plugin_id = NEW.id) OR EXISTS (
    SELECT 1 FROM plugin_version v, unnest(NEW.scopes) s
    WHERE v.id = NEW.active_version AND s = ANY (ARRAY{list(scopes)})
      AND (v.manifest->'scopes' ? s OR v.manifest->'optional_scopes' ? s));
  RETURN NEW;
END
$$;
"""


INTERNAL = "cf_integration_agreed(text)"
API = ["cf_integration_attendance(timestamptz, timestamptz)", "cf_integration_occurrence_start(uuid)",
       "cf_integration_changes(bigint, integer)", "cf_integration_group_members(uuid)",
       "cf_integration_news(timestamptz, uuid, integer)", "cf_plugin_record_count(uuid, text)",
       "cf_plugin_assistants()"]


def upgrade() -> None:
    op.execute("ALTER TABLE webhook_delivery ADD COLUMN again boolean NOT NULL DEFAULT false")
    op.execute("""ALTER TABLE plugin ADD COLUMN update_check boolean NOT NULL DEFAULT false,
                  ADD COLUMN assistant boolean NOT NULL DEFAULT false,
                  ADD COLUMN update_checked_at timestamptz, ADD COLUMN update_found jsonb,
                  ADD COLUMN update_error text""")
    op.execute(LISTED)
    op.execute(CHANGES)
    op.execute(SCHEDULE)
    op.execute(groups_bound((*GROUP_SCOPES, "attendance:read")))
    op.execute(FUNCTIONS)
    op.execute(AGREED)
    op.execute(commitments("SELECT cf_integration_agreed('commitments:read') AS id"))
    op.execute(f"REVOKE ALL ON FUNCTION {INTERNAL} FROM PUBLIC, cf_api, cf_worker")
    for f in API:
        op.execute(f"REVOKE ALL ON FUNCTION {f} FROM PUBLIC, cf_api, cf_worker")
        op.execute(f"GRANT EXECUTE ON FUNCTION {f} TO cf_api")


def downgrade() -> None:
    op.execute(groups_bound(GROUP_SCOPES))
    op.execute("""DROP TRIGGER member_listed_event ON member; DROP TRIGGER member_listed_event_new ON member;
                  DROP FUNCTION cf_trg_member_listed_event();""")
    op.execute(commitments(OLD_WHO.format(scope="'commitments:read'")))
    op.execute("DROP TRIGGER service_changes_reset ON service_account")
    op.execute("DROP FUNCTION " + ", ".join([*API, INTERNAL, "cf_trg_service_changes_reset()"]))
    op.execute("DROP TABLE service_change, plugin_schedule_run")
    op.execute("ALTER TABLE service_account DROP COLUMN changes_at, DROP COLUMN changes_dropped")
    op.execute("ALTER TABLE webhook_delivery DROP COLUMN again")
    op.execute("""ALTER TABLE plugin DROP COLUMN update_check, DROP COLUMN update_checked_at, DROP COLUMN update_found,
                  DROP COLUMN update_error, DROP COLUMN assistant""")
