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
       "cf_integration_group_members(uuid)", "cf_integration_news(timestamptz, uuid, integer)"]


def upgrade() -> None:
    op.execute("ALTER TABLE webhook_delivery ADD COLUMN again boolean NOT NULL DEFAULT false")
    op.execute(LISTED)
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
    op.execute("DROP FUNCTION " + ", ".join([*API, INTERNAL]))
    op.execute("ALTER TABLE webhook_delivery DROP COLUMN again")
