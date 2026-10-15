"""Integrationen von außen (SPEC-plattform § 4.4): Dienstkonten mit API-Tokens, Webhooks, Erweiterungsdaten.

- service_account: kein Mitglied. Name, Rechte (`scopes`: `events:read`, `members:read`, `news:read`, `notify:send`,
  `ext:write:<namespace>`), optional beschränkt auf ein Rudel (`rudel_id`), abschaltbar.
- service_token: nur der SHA-256 des Tokens; Ablauf, Widerruf, letzte Nutzung und das Rate-Limit-Fenster stehen auf
  der Zeile (gilt über mehrere API-Prozesse hinweg).
- webhook_subscription/webhook_delivery: Abos je Dienstkonto auf Ereignisarten aus dem festen Katalog
  (`integrations.CATALOG`); das Geheimnis für die Signatur liegt verschlüsselt (Fernet mit CF_SECRET_KEY) auf der Zeile.
  Zustellung wie `notification_delivery`: Status, Versuche, `not_before` als Backoff.
- extension_record: Erweiterungsdaten einer Integration (`namespace`, `type`, `key`), Besitzer club/rudel/event/
  occurrence/member. Die Zielgruppe kopiert ein Trigger vom Besitzer auf die Zeile (`aud_*`, `in_window`, wie bei
  Fahrten), damit der Sync sie in den vorhandenen Buckets ausliefert (ADR 0001 Befund 2: keine Unterabfrage je
  Besitzer).
  Gelöscht wird weich (`deleted_at`); fällt der Besitzer weg (Termin gelöscht), löscht ein Trigger mit.

Eigener Kontext statt Mitglieds-RLS: Dienstkonten sind keine Mitglieder, `cf_member()` bleibt leer. Die API setzt
`app.integration_id`; `cf_integration()` liest es. Schreiben in `extension_record` erlaubt RLS nur mit passendem Recht
`ext:write:<namespace>` (`cf_integration_may_write`). Gelesen wird über DEFINER-Funktionen, die Recht und Rudel selbst
prüfen (`cf_integration_occurrences`, `cf_integration_members`). Die Verwaltung (Konten, Tokens, Abos, Zustell-Log) ist
nur für Vereins-Admins lesbar und läuft über REST, nie über den Sync.

Revision ID: 0026
"""

from alembic import op

revision = "0026"
down_revision = "0023"  # vorläufig hinter dem Admin-Bereich; Umketten an 0025 (Karten) macht der Integrator

AUD = """
  aud_club boolean NOT NULL DEFAULT false,
  aud_rudel jsonb NOT NULL DEFAULT '[]',
  aud_members jsonb NOT NULL DEFAULT '[]',
  aud_always jsonb NOT NULL DEFAULT '[]',
  in_window boolean NOT NULL DEFAULT true"""

ADMIN_TABLES = ["service_account", "service_token", "webhook_subscription", "webhook_delivery"]

SCHEMA = f"""
CREATE TABLE service_account (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  scopes text[] NOT NULL DEFAULT '{{}}',
  rudel_id uuid REFERENCES rudel(id),
  created_by uuid REFERENCES member(id),
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX service_account_name ON service_account (lower(name));

CREATE TABLE service_token (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES service_account(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  prefix text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  last_used_at timestamptz,
  use_count bigint NOT NULL DEFAULT 0,
  rate_window timestamptz NOT NULL DEFAULT now(),
  rate_count integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON service_token (account_id);

CREATE TABLE webhook_subscription (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES service_account(id) ON DELETE CASCADE,
  url text NOT NULL CHECK (length(url) <= 1000),
  secret_enc text NOT NULL,
  event_types text[] NOT NULL CHECK (cardinality(event_types) > 0),
  failures integer NOT NULL DEFAULT 0,
  disabled_at timestamptz,
  disabled_reason text,
  created_by uuid REFERENCES member(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON webhook_subscription (account_id);

CREATE TABLE webhook_delivery (
  id uuid PRIMARY KEY,
  subscription_id uuid NOT NULL REFERENCES webhook_subscription(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES service_account(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'suppressed', 'cancelled')),
  reason text,
  attempts integer NOT NULL DEFAULT 0,
  not_before timestamptz NOT NULL DEFAULT now(),
  last_status integer,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscription_id, event_id)
);
CREATE INDEX webhook_delivery_due ON webhook_delivery (not_before) WHERE status = 'pending';
CREATE INDEX ON webhook_delivery (account_id, created_at);

CREATE TABLE extension_record (
  id uuid PRIMARY KEY,
  account_id uuid REFERENCES service_account(id) ON DELETE SET NULL,
  namespace text NOT NULL CHECK (namespace ~ '^[a-z][a-z0-9-]{{1,39}}$'),
  type text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.-]{{0,39}}$'),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 100),
  owner_type text NOT NULL CHECK (owner_type IN ('club', 'rudel', 'event', 'occurrence', 'member')),
  owner_id uuid,
  data jsonb NOT NULL CHECK (length(data::text) <= 16384),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,{AUD},
  CHECK ((owner_type = 'club') = (owner_id IS NULL)),
  UNIQUE (namespace, type, key)
);
CREATE INDEX extension_record_owner ON extension_record (owner_type, owner_id) WHERE deleted_at IS NULL;
CREATE INDEX extension_record_deleted ON extension_record (deleted_at) WHERE deleted_at IS NOT NULL;
-- Rate-Limit für `ext.action` je Person und Baustein (integrations.ext_action)
CREATE INDEX domain_event_ext_action ON domain_event (aggregate_id, actor_id, occurred_at)
  WHERE type = 'ExtensionAction';
"""

FUNCTIONS = """
CREATE FUNCTION cf_integration() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.integration_id', true), '')::uuid $$;

-- Darf das Dienstkonto im aktuellen Kontext in diesen Namespace schreiben?
CREATE FUNCTION cf_integration_may_write(ns text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT EXISTS (SELECT 1 FROM service_account WHERE id = cf_integration() AND disabled_at IS NULL
                 AND ('ext:write:' || ns) = ANY (scopes))
$$;

-- Anmeldung mit Token: prüft Ablauf, Widerruf und Konto, zählt die Nutzung und das Fenster für das Rate-Limit
-- (eine Minute). Ohne Mitglieds- oder Integrationskontext aufrufbar; gibt nichts preis außer dem eigenen Konto.
CREATE FUNCTION cf_integration_login(p_hash text)
RETURNS TABLE (token_id uuid, account_id uuid, name text, scopes text[], rudel_id uuid, state text, used integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE t record;
BEGIN
  SELECT st.id, st.account_id, st.expires_at, st.revoked_at, a.name, a.scopes, a.rudel_id, a.disabled_at
    INTO t FROM service_token st JOIN service_account a ON a.id = st.account_id WHERE st.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF t.revoked_at IS NOT NULL OR t.disabled_at IS NOT NULL THEN
    RETURN QUERY SELECT t.id, t.account_id, t.name, t.scopes, t.rudel_id, 'revoked'::text, 0;
    RETURN;
  END IF;
  IF t.expires_at <= now() THEN
    RETURN QUERY SELECT t.id, t.account_id, t.name, t.scopes, t.rudel_id, 'expired'::text, 0;
    RETURN;
  END IF;
  RETURN QUERY
  UPDATE service_token SET last_used_at = now(), use_count = use_count + 1,
    rate_count = CASE WHEN rate_window > now() - interval '1 minute' THEN rate_count + 1 ELSE 1 END,
    rate_window = CASE WHEN rate_window > now() - interval '1 minute' THEN rate_window ELSE now() END
  WHERE id = t.id
  RETURNING id, t.account_id, t.name, t.scopes, t.rudel_id, 'ok'::text, rate_count;
END
$$;

-- Darf ein Dienstkonto eine Zeile mit dieser Zielgruppe sehen? An den Verein immer; an Rudel nur über ein nicht
-- privates Rudel (SPEC.md § 4.1 Regel 2: private Rudel sieht auch kein Vereins-Admin), mit Beschränkung nur über das
-- eigene Rudel. Private Termine mit Einladung haben weder `aud_club` noch `aud_rudel` und fallen damit heraus.
CREATE FUNCTION cf_integration_audience_ok(p_club boolean, p_rudel jsonb, p_account_rudel uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT p_club OR EXISTS (
    SELECT 1 FROM jsonb_array_elements_text(p_rudel) x(id) JOIN rudel r ON r.id = x.id::uuid
    WHERE r.visibility <> 'private' AND (p_account_rudel IS NULL OR r.id = p_account_rudel))
$$;

-- Rudel-IDs ohne private Rudel (für die Ausgabe)
CREATE FUNCTION cf_integration_public_rudel(p_rudel jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT coalesce(jsonb_agg(x.id ORDER BY x.id), '[]') FROM jsonb_array_elements_text(p_rudel) x(id)
  WHERE EXISTS (SELECT 1 FROM rudel r WHERE r.id = x.id::uuid AND r.visibility <> 'private')
$$;

-- Termine für `events:read`: nur solche an den Verein oder an nicht private Rudel (keine privaten mit Einladung), mit
-- Beschränkung auf ein Rudel nur dessen und die des Vereins. Ohne Recht nichts.
CREATE FUNCTION cf_integration_occurrences(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (id uuid, event_id uuid, title text, start_at timestamptz, end_at timestamptz, all_day boolean,
               location text, cancelled_at timestamptz, rudel_ids jsonb, capacity integer, going integer,
               maybe integer, waitlist integer, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT o.id, o.event_id, coalesce(o.title_override, e.title), o.start_at, o.end_at, e.all_day,
         coalesce(o.location_override, e.location), o.cancelled_at, cf_integration_public_rudel(e.rudel_ids),
         coalesce(o.capacity_override, e.capacity), coalesce(s.going, 0), coalesce(s.maybe, 0),
         coalesce(s.waitlist, 0), greatest(o.updated_at, e.updated_at)
  FROM occurrence o JOIN event e ON e.id = o.event_id
  LEFT JOIN occurrence_stats s ON s.id = o.id
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'events:read' = ANY (a.scopes)
  WHERE e.deleted_at IS NULL AND o.start_at >= p_from AND o.start_at < p_to
    AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id)
  ORDER BY o.start_at, o.id
$$;

-- Mitglieder für `members:read`: nur die Projektion für alle Mitglieder (Felder mit Freigabe „alle Mitglieder“), ohne
-- App-gesperrte Personen; mit Beschränkung auf ein Rudel nur dessen Mitglieder, und nur, solange es nicht privat ist
CREATE FUNCTION cf_integration_members()
RETURNS TABLE (id uuid, display_name text, first_name text, last_name text, joined_year smallint, fields jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT p.id, p.display_name, p.first_name, p.last_name, p.joined_year, p.fields
  FROM sync_member_public p
  JOIN member m ON m.id = p.id AND m.app_blocked_at IS NULL
  JOIN service_account a ON a.id = cf_integration() AND a.disabled_at IS NULL AND 'members:read' = ANY (a.scopes)
  WHERE a.rudel_id IS NULL
     OR (EXISTS (SELECT 1 FROM rudel r WHERE r.id = a.rudel_id AND r.visibility <> 'private')
         AND EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = p.id AND rm.rudel_id = a.rudel_id))
  ORDER BY p.display_name, p.id
$$;

-- Darf das Dienstkonto Erweiterungsdaten an diesen Besitzer hängen? Den Besitzer muss es geben; Termine nur solche,
-- die es auch lesen dürfte (nicht privat, nicht nur in privaten Rudeln), Rudel nur nicht private; mit Beschränkung auf
-- ein Rudel nur Besitzer in diesem Rudel
CREATE FUNCTION cf_integration_owner_ok(p_type text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT coalesce((SELECT CASE p_type
    WHEN 'club' THEN a.rudel_id IS NULL
    WHEN 'rudel' THEN EXISTS (SELECT 1 FROM rudel WHERE id = p_id AND visibility <> 'private')
      AND (a.rudel_id IS NULL OR a.rudel_id = p_id)
    WHEN 'member' THEN EXISTS (SELECT 1 FROM member WHERE id = p_id AND status = 'active')
      AND (a.rudel_id IS NULL
           OR (EXISTS (SELECT 1 FROM rudel WHERE id = a.rudel_id AND visibility <> 'private')
               AND EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = p_id AND rudel_id = a.rudel_id)))
    WHEN 'event' THEN EXISTS (SELECT 1 FROM event e WHERE e.id = p_id AND e.deleted_at IS NULL
      AND cf_integration_audience_ok(e.aud_club, e.aud_rudel, a.rudel_id))
    WHEN 'occurrence' THEN EXISTS (SELECT 1 FROM occurrence o JOIN event e ON e.id = o.event_id
      WHERE o.id = p_id AND e.deleted_at IS NULL AND cf_integration_audience_ok(o.aud_club, o.aud_rudel, a.rudel_id))
    ELSE false END
  FROM service_account a WHERE a.id = cf_integration() AND a.disabled_at IS NULL), false)
$$;

-- Eigene Benachrichtigungen seit `p_since` für Kontingent und Dubletten (`/notify`); das Audit-Log selbst lesen nur
-- Vereins-Admins
CREATE FUNCTION cf_integration_notices(p_since timestamptz)
RETURNS TABLE (at timestamptz, audience text, digest text, notice_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT at, after->>'audience', after->>'digest', after->>'notice_id' FROM audit_log
  WHERE action = 'integration.notify' AND target_type = 'service_account' AND target_id = cf_integration()
    AND at >= p_since
  ORDER BY at
$$;

-- Zielgruppe einer Zeile vom Besitzer: Verein alle, Rudel dessen Mitglieder (wie Kanäle), Termin und Serie wie die
-- Termin-Zeile (inkl. Sync-Fenster), Person nur sie selbst
CREATE FUNCTION cf_trg_extension_record_audience() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  NEW.aud_club := false; NEW.aud_rudel := '[]'; NEW.aud_members := '[]'; NEW.aud_always := '[]';
  NEW.in_window := true;
  CASE NEW.owner_type
    WHEN 'club' THEN NEW.aud_club := true;
    WHEN 'rudel' THEN NEW.aud_rudel := jsonb_build_array(NEW.owner_id::text);
    WHEN 'member' THEN NEW.aud_members := jsonb_build_array(NEW.owner_id::text);
    WHEN 'event' THEN
      SELECT aud_club, aud_rudel, aud_members, aud_always INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members,
             NEW.aud_always FROM event WHERE id = NEW.owner_id;
    WHEN 'occurrence' THEN
      SELECT aud_club, aud_rudel, aud_members, aud_always, in_window
        INTO NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window
        FROM occurrence WHERE id = NEW.owner_id;
  END CASE;
  RETURN NEW;
END
$$;

-- Admin: alle Erweiterungsdaten eines Namespace löschen (weich, der Sync entfernt sie von den Geräten)
CREATE FUNCTION cf_ext_delete_namespace(ns text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE n integer;
BEGIN
  IF NOT cf_i_am_club_admin() THEN
    RETURN 0;
  END IF;
  UPDATE extension_record SET deleted_at = now(), updated_at = now() WHERE namespace = ns AND deleted_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Admin: Zahl der Zeilen je Namespace (ohne Inhalte)
CREATE FUNCTION cf_ext_namespaces() RETURNS TABLE (namespace text, records bigint, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$
  SELECT namespace, count(*), max(updated_at) FROM extension_record
  WHERE deleted_at IS NULL AND cf_i_am_club_admin() GROUP BY namespace ORDER BY namespace
$$;

CREATE FUNCTION cf_trg_occurrence_extensions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE extension_record SET deleted_at = now(), updated_at = now()
    WHERE owner_type = 'occurrence' AND owner_id = OLD.id AND deleted_at IS NULL;
    RETURN NULL;
  END IF;
  UPDATE extension_record SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                              aud_always = NEW.aud_always, in_window = NEW.in_window, updated_at = now()
  WHERE owner_type = 'occurrence' AND owner_id = NEW.id
    AND (aud_club, aud_rudel, aud_members, aud_always, in_window)
        IS DISTINCT FROM (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always, NEW.in_window);
  RETURN NULL;
END
$$;

CREATE FUNCTION cf_trg_event_extensions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN
    UPDATE extension_record SET deleted_at = now(), updated_at = now()
    WHERE deleted_at IS NULL AND ((owner_type = 'event' AND owner_id = NEW.id)
      OR (owner_type = 'occurrence' AND owner_id IN (SELECT id FROM occurrence WHERE event_id = NEW.id)));
    RETURN NULL;
  END IF;
  UPDATE extension_record SET aud_club = NEW.aud_club, aud_rudel = NEW.aud_rudel, aud_members = NEW.aud_members,
                              aud_always = NEW.aud_always, updated_at = now()
  WHERE owner_type = 'event' AND owner_id = NEW.id
    AND (aud_club, aud_rudel, aud_members, aud_always)
        IS DISTINCT FROM (NEW.aud_club, NEW.aud_rudel, NEW.aud_members, NEW.aud_always);
  RETURN NULL;
END
$$;
"""

TRIGGERS = """
CREATE TRIGGER extension_record_audience BEFORE INSERT OR UPDATE OF owner_type, owner_id ON extension_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_extension_record_audience();
CREATE TRIGGER occurrence_extensions AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, in_window
  OR DELETE ON occurrence FOR EACH ROW EXECUTE FUNCTION cf_trg_occurrence_extensions();
CREATE TRIGGER event_extensions AFTER UPDATE OF aud_club, aud_rudel, aud_members, aud_always, deleted_at ON event
  FOR EACH ROW EXECUTE FUNCTION cf_trg_event_extensions();
"""

# Mitglieder lesen über den Besitzer (wie authz.extension_record), Dienstkonten mit Schreibrecht ihren Namespace
EXT_MEMBER = """deleted_at IS NULL AND cf_member() IS NOT NULL AND (
    owner_type = 'club'
    OR (owner_type = 'rudel' AND owner_id = ANY (ARRAY(SELECT cf_my_rudel_ids())))
    OR (owner_type = 'event' AND owner_id = ANY (ARRAY(SELECT cf_visible_event_ids())))
    OR (owner_type = 'occurrence' AND owner_id = ANY (ARRAY(SELECT cf_visible_occurrence_ids())))
    OR (owner_type = 'member' AND owner_id = cf_member()))"""
EXT_WRITE = "cf_integration_may_write(namespace)"


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(TRIGGERS)
    for t in [*ADMIN_TABLES, "extension_record"]:
        op.execute(f"ALTER TABLE {t} ENABLE ROW LEVEL SECURITY")
    for t in ADMIN_TABLES:
        op.execute(f"""
CREATE POLICY {t}_select ON {t} FOR SELECT TO cf_api USING (cf_i_am_club_admin());
CREATE POLICY {t}_insert ON {t} FOR INSERT TO cf_api WITH CHECK (cf_i_am_club_admin());
CREATE POLICY {t}_update ON {t} FOR UPDATE TO cf_api USING (cf_i_am_club_admin()) WITH CHECK (cf_i_am_club_admin());
CREATE POLICY {t}_delete ON {t} FOR DELETE TO cf_api USING (cf_i_am_club_admin());
""")
    op.execute(f"""
CREATE POLICY extension_record_select ON extension_record FOR SELECT TO cf_api
  USING (({EXT_MEMBER}) OR {EXT_WRITE});
CREATE POLICY extension_record_insert ON extension_record FOR INSERT TO cf_api WITH CHECK ({EXT_WRITE});
CREATE POLICY extension_record_update ON extension_record FOR UPDATE TO cf_api USING ({EXT_WRITE})
  WITH CHECK ({EXT_WRITE});
REVOKE DELETE ON extension_record FROM cf_api;
""")
    op.execute("ALTER PUBLICATION powersync ADD TABLE extension_record")


def downgrade() -> None:
    op.execute("""
DROP INDEX domain_event_ext_action;
DROP TRIGGER occurrence_extensions ON occurrence;
DROP TRIGGER event_extensions ON event;
DROP TABLE extension_record, webhook_delivery, webhook_subscription, service_token, service_account;
DROP FUNCTION cf_trg_event_extensions(), cf_trg_occurrence_extensions(), cf_ext_namespaces(),
  cf_ext_delete_namespace(text), cf_trg_extension_record_audience(),
  cf_integration_owner_ok(text, uuid), cf_integration_members(), cf_integration_occurrences(timestamptz, timestamptz),
  cf_integration_public_rudel(jsonb), cf_integration_audience_ok(boolean, jsonb, uuid),
  cf_integration_notices(timestamptz),
  cf_integration_login(text), cf_integration_may_write(text), cf_integration();
""")
