"""Assistenten verbinden sich über eine Anmeldeseite (OAuth, Entwurf 0.9 § 6).

- `oauth_connection`: ein Assistent, dem eine Person zugestimmt hat. Er ist der Zugang (`credential_id`) und zugleich
  die Familie seiner Token: Endet er, endet jedes davon. `rights` ist, was die Person angekreuzt hat.
- `oauth_code`: Einmal-Code nach der Zustimmung, eine Minute gültig. Der erste Versuch verbraucht ihn, auch ein
  falscher; kommt er ein zweites Mal, endet die Verbindung, die aus ihm entstand.
- `oauth_token`: Zugangs- und Erneuerungstoken, nur als SHA-256. Verbrauchte Erneuerungstoken bleiben bis zu ihrem
  Ablauf stehen, sonst fiele ein zweiter Gebrauch nicht auf. Die API kommt an die Tabelle nur über die Funktionen hier.
- Austritt, App-Sperre und gelöschtes App-Konto beenden Verbindungen im selben Trigger wie Keys (0057).
- Nichts davon geht in den Sync.
- Gesperrt wird überall in dieser Reihenfolge, sonst verklemmt sich etwas: Liste der Server
  (`club_config.lock_assistants`), Person (`cf_oauth_person`), `member`, `session`, Codes, Verbindungen, Token.

Revision ID: 0062
"""

from alembic import op

revision = "0062"
down_revision = "0057"

SCHEMA = """
CREATE TABLE oauth_connection (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  client_id text NOT NULL CHECK (length(client_id) <= 1000),
  client_name text NOT NULL CHECK (length(client_name) BETWEEN 1 AND 60),
  redirect_host text NOT NULL,
  rights text[] NOT NULL CHECK (cardinality(rights) > 0 AND rights <@ ARRAY['read', 'write', 'people', 'publish']),
  resource text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  use_count bigint NOT NULL DEFAULT 0,
  rate_window timestamptz,
  rate_count integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoked_reason text CHECK (revoked_reason IN ('self', 'club_admin', 'member_inactive', 'app_blocked', 'app_deletion',
                                                'token_reuse', 'not_allowed')),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX ON oauth_connection (member_id);

CREATE TABLE oauth_code (
  id uuid PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  client_name text NOT NULL,
  redirect_uri text NOT NULL,
  redirect_host text NOT NULL,
  challenge text NOT NULL,
  resource text NOT NULL,
  rights text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  connection_id uuid REFERENCES oauth_connection(id) ON DELETE SET NULL
);
CREATE INDEX ON oauth_code (member_id);
CREATE INDEX ON oauth_code (connection_id);

CREATE TABLE oauth_token (
  token_hash text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES oauth_connection(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,  -- Zugang: erste Anfrage damit; Erneuerung: eingelöst oder durch ein neues Paar ersetzt
  previous text  -- Erneuerungstoken, aus dem es entstand
);
CREATE INDEX ON oauth_token (connection_id);

ALTER TABLE oauth_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_code ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_token ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON oauth_connection, oauth_code, oauth_token FROM cf_powersync, cf_api;
GRANT SELECT (id, member_id, client_id, client_name, redirect_host, rights, created_at, expires_at, last_used_at,
              use_count, revoked_at, revoked_reason) ON oauth_connection TO cf_api;
GRANT UPDATE (revoked_at, revoked_reason) ON oauth_connection TO cf_api;
GRANT INSERT ON oauth_code TO cf_api;
CREATE POLICY oauth_connection_select ON oauth_connection FOR SELECT TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY oauth_connection_update ON oauth_connection FOR UPDATE TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin()) WITH CHECK (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY oauth_code_insert ON oauth_code FOR INSERT TO cf_api
  WITH CHECK (member_id = cf_member() AND used_at IS NULL AND connection_id IS NULL);
"""

FUNCTIONS = """
CREATE FUNCTION cf_oauth_alive(p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM member m WHERE m.id = p_member AND m.status = 'active' AND m.app_blocked_at IS NULL
                   AND m.app_deletion_at IS NULL)
$$;
REVOKE ALL ON FUNCTION cf_oauth_alive(uuid) FROM PUBLIC, cf_api, cf_worker;

-- Hält auseinander, was die Zahl der Verbindungen einer Person ändert. Die Zeile in `member` taugt dafür nicht: Zwei
-- Einlösungen halten sie gleichzeitig (FOR SHARE).
CREATE FUNCTION cf_oauth_person(p_member uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT pg_advisory_xact_lock(hashtextextended('cf_oauth_person:' || p_member, 0))
$$;
REVOKE ALL ON FUNCTION cf_oauth_person(uuid) FROM PUBLIC, cf_api, cf_worker;

-- Vor dem Code einer Zustimmung: Jede Seite gibt höchstens einen (`oauth_code.id`), offene zählen zur Grenze. `again`
-- heißt Doppelklick, der Code ist noch derselbe.
CREATE FUNCTION cf_oauth_room(p_page uuid, p_rights text[], p_max integer) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE o oauth_code; n integer;
BEGIN
  PERFORM cf_oauth_person(cf_member());
  SELECT * INTO o FROM oauth_code WHERE id = p_page;
  IF FOUND THEN
    RETURN CASE WHEN o.member_id = cf_member() AND o.rights = p_rights AND o.used_at IS NULL AND o.expires_at > now()
                THEN 'again' ELSE 'used' END;
  END IF;
  SELECT (SELECT count(*) FROM oauth_connection WHERE member_id = cf_member() AND revoked_at IS NULL
            AND expires_at > now())
       + (SELECT count(*) FROM oauth_code WHERE member_id = cf_member() AND used_at IS NULL AND expires_at > now())
    INTO n;
  RETURN CASE WHEN n >= p_max THEN 'full' ELSE 'ok' END;
END
$$;

-- Code einlösen, erster Schritt: verbraucht ihn in jedem Fall. `ok` heißt nur frisch; Programm, Rückleitung und PKCE
-- vergleicht die API. Ohne Zeile gibt es den Code nicht. `ended` ist die Verbindung, die ein zweiter Gebrauch beendet.
CREATE FUNCTION cf_oauth_take_code(p_hash text)
RETURNS TABLE (code_id uuid, state text, client_id text, redirect_uri text, challenge text, resource text,
               ended uuid, member_id uuid, client_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c oauth_code;
BEGIN
  SELECT * INTO c FROM oauth_code o WHERE o.code_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  code_id := c.id; client_id := c.client_id; redirect_uri := c.redirect_uri; challenge := c.challenge;
  resource := c.resource; member_id := c.member_id; client_name := c.client_name;
  state := CASE WHEN c.used_at IS NOT NULL THEN 'reused' WHEN c.expires_at <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'reused' THEN
    UPDATE oauth_connection o SET revoked_at = now(), revoked_reason = 'token_reuse'
      WHERE o.id = c.connection_id AND o.revoked_at IS NULL RETURNING o.id INTO ended;
  ELSE
    UPDATE oauth_code o SET used_at = now() WHERE o.id = c.id;
  END IF;
  RETURN NEXT;
END
$$;

-- Zweiter Schritt: Verbindung mit ihrem ersten Paar Token. Ohne Zeile ist die Person inzwischen draußen oder hat schon
-- so viele Verbindungen, wie sie darf.
CREATE FUNCTION cf_oauth_connect(p_code uuid, p_connection uuid, p_access text, p_refresh text, p_access_ttl interval,
                                 p_refresh_ttl interval, p_max integer)
RETURNS TABLE (member_id uuid, client_name text, rights text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c oauth_code; who uuid;
BEGIN
  SELECT o.member_id INTO who FROM oauth_code o WHERE o.id = p_code;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM cf_oauth_person(who);
  -- ein Austritt im selben Augenblick wartet oder ist schon zu sehen: Sein Trigger soll keine Verbindung verpassen
  PERFORM 1 FROM member m WHERE m.id = who FOR SHARE;
  IF NOT cf_oauth_alive(who) THEN RETURN; END IF;
  SELECT * INTO c FROM oauth_code o WHERE o.id = p_code AND o.used_at IS NOT NULL AND o.connection_id IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF (SELECT count(*) FROM oauth_connection o WHERE o.member_id = who AND o.revoked_at IS NULL
        AND o.expires_at > now()) >= p_max THEN RETURN; END IF;
  INSERT INTO oauth_connection (id, member_id, client_id, client_name, redirect_host, rights, resource, expires_at)
    VALUES (p_connection, c.member_id, c.client_id, c.client_name, c.redirect_host, c.rights, c.resource,
            now() + p_refresh_ttl);
  INSERT INTO oauth_token (token_hash, connection_id, kind, expires_at)
    VALUES (p_access, p_connection, 'access', now() + p_access_ttl),
           (p_refresh, p_connection, 'refresh', now() + p_refresh_ttl);
  UPDATE oauth_code o SET connection_id = p_connection WHERE o.id = c.id;
  member_id := c.member_id; client_name := c.client_name; rights := c.rights;
  RETURN NEXT;
END
$$;

-- Erneuern: Das alte Token gilt einmal. Ein zweites Mal beendet die Verbindung, denn eines der beiden ist gestohlen.
-- Ausnahme für eine verlorene Antwort oder zwei gleichzeitige Anfragen: Bis 30 Sekunden danach geht es noch einmal,
-- wenn vom Paar daraus noch nichts benutzt ist. Dieses Paar wird ungültig: Sein Zugang ist weg, sein Erneuerungstoken
-- gilt als benutzt. Legt es noch jemand vor, sind zwei im Spiel, und die Verbindung endet; ebenso beim dritten Mal.
-- Wer es für ein anderes Programm oder ein anderes Ziel vorlegt, ändert nichts.
CREATE FUNCTION cf_oauth_refresh(p_hash text, p_client text, p_resource text, p_access text, p_refresh text,
                                 p_access_ttl interval, p_refresh_ttl interval)
RETURNS TABLE (state text, connection_id uuid, member_id uuid, client_name text, redirect_host text, rights text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE t oauth_token; c oauth_connection; again boolean;
BEGIN
  -- erst die Verbindung, dann das Token: dieselbe Reihenfolge wie beim Widerruf, zwei gleiche Anfragen warten hier
  SELECT o.* INTO c FROM oauth_connection o JOIN oauth_token x ON x.connection_id = o.id
    WHERE x.token_hash = p_hash AND x.kind = 'refresh' FOR UPDATE OF o;
  IF NOT FOUND OR c.client_id <> p_client OR c.resource <> p_resource THEN RETURN; END IF;
  SELECT * INTO t FROM oauth_token x WHERE x.token_hash = p_hash FOR UPDATE;
  SELECT t.used_at > now() - interval '30 seconds' AND count(*) = 2 AND count(x.used_at) = 0 INTO again
    FROM oauth_token x WHERE x.connection_id = c.id AND x.previous = p_hash;
  connection_id := c.id; member_id := c.member_id; client_name := c.client_name; rights := c.rights;
  redirect_host := c.redirect_host;
  state := CASE WHEN c.revoked_at IS NOT NULL OR NOT cf_oauth_alive(c.member_id) THEN 'revoked'
                WHEN t.used_at IS NOT NULL AND NOT again THEN 'reused'
                WHEN t.expires_at <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'reused' THEN
    UPDATE oauth_connection o SET revoked_at = now(), revoked_reason = 'token_reuse' WHERE o.id = c.id;
  ELSIF state = 'ok' THEN
    DELETE FROM oauth_token x WHERE x.connection_id = c.id AND x.previous = p_hash AND x.kind = 'access';
    UPDATE oauth_token x SET used_at = coalesce(x.used_at, now())
      WHERE x.connection_id = c.id AND (x.token_hash = p_hash OR x.previous = p_hash);
    INSERT INTO oauth_token (token_hash, connection_id, kind, expires_at, previous)
      VALUES (p_access, c.id, 'access', now() + p_access_ttl, p_hash),
             (p_refresh, c.id, 'refresh', now() + p_refresh_ttl, p_hash);
    UPDATE oauth_connection o SET expires_at = now() + p_refresh_ttl WHERE o.id = c.id;
  END IF;
  RETURN NEXT;
END
$$;

-- Anfrage mit einem Zugangstoken, wie cf_personal_login. Gezählt wird je Verbindung: Erneuern setzt die Grenze nicht
-- zurück. Für ein anderes Ziel ausgestellt heißt unbekannt.
CREATE FUNCTION cf_oauth_login(p_hash text, p_resource text)
RETURNS TABLE (connection_id uuid, member_id uuid, name text, client_id text, redirect_host text, granted text[],
               state text, used integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c oauth_connection; ends timestamptz;
BEGIN
  SELECT o.* INTO c FROM oauth_connection o JOIN oauth_token x ON x.connection_id = o.id
    WHERE x.token_hash = p_hash AND x.kind = 'access' AND o.resource = p_resource FOR UPDATE OF o;
  IF NOT FOUND THEN RETURN; END IF;
  -- erst jetzt: Während des Wartens kann ein zweites Erneuern dieses Token ersetzt haben
  SELECT x.expires_at INTO ends FROM oauth_token x WHERE x.token_hash = p_hash;
  IF NOT FOUND THEN RETURN; END IF;
  connection_id := c.id; member_id := c.member_id; name := c.client_name; client_id := c.client_id;
  redirect_host := c.redirect_host; granted := '{}'; used := 0;
  state := CASE WHEN c.revoked_at IS NOT NULL OR NOT cf_oauth_alive(c.member_id) THEN 'revoked'
                WHEN ends <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'ok' THEN
    UPDATE oauth_token x SET used_at = now() WHERE x.token_hash = p_hash AND x.used_at IS NULL;
    UPDATE oauth_connection o SET last_used_at = now(), use_count = o.use_count + 1,
      rate_count = CASE WHEN o.rate_window > now() - interval '1 minute' THEN o.rate_count + 1 ELSE 1 END,
      rate_window = CASE WHEN o.rate_window > now() - interval '1 minute' THEN o.rate_window ELSE now() END
    WHERE o.id = c.id RETURNING o.rate_count INTO used;
    granted := ARRAY(SELECT r FROM unnest(c.rights) r WHERE cf_may_use('personal:' || r, NULL, c.member_id) ORDER BY r);
  END IF;
  RETURN NEXT;
END
$$;

CREATE FUNCTION cf_oauth_listed(p_client text, p_redirect_host text, p_hosts text[], p_local boolean)
RETURNS boolean
LANGUAGE sql IMMUTABLE AS
$$
  SELECT h = ANY(p_hosts) AND CASE WHEN p_redirect_host IN ('localhost', '127.0.0.1', '::1') THEN p_local
                                   ELSE p_redirect_host = h OR p_redirect_host = ANY(p_hosts) END
  FROM lower(split_part(split_part(p_client, '/', 3), ':', 1)) h
$$;

-- „Alle Sitzungen beenden“ (club_admin.member_end_sessions): auch eine Zustimmung, deren Code noch offen ist
CREATE FUNCTION cf_oauth_end(p_member uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer;
BEGIN
  IF NOT cf_is_club_admin() THEN RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = '42501'; END IF;
  -- wartet auf eine Einlösung, die gerade läuft (cf_oauth_connect hält den Code): Danach steht die Verbindung unten mit
  DELETE FROM oauth_code WHERE member_id = p_member AND connection_id IS NULL;
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'club_admin'
    WHERE member_id = p_member AND revoked_at IS NULL AND expires_at > now();
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Nach einer Änderung der Liste (club_config.end_unlisted): Der Server, der für den Assistenten bürgt, und der, an den
-- es zurückging, müssen noch zugelassen sein
CREATE FUNCTION cf_oauth_end_unlisted(p_hosts text[], p_local boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer;
BEGIN
  IF NOT cf_is_club_admin() THEN RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = '42501'; END IF;
  DELETE FROM oauth_code WHERE used_at IS NULL AND NOT cf_oauth_listed(client_id, redirect_host, p_hosts, p_local);
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'not_allowed'
    WHERE revoked_at IS NULL AND expires_at > now()
      AND NOT cf_oauth_listed(client_id, redirect_host, p_hosts, p_local);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
"""

GRANTS = """
REVOKE ALL ON FUNCTION cf_oauth_take_code(text), cf_oauth_login(text, text), cf_oauth_end(uuid),
  cf_oauth_end_unlisted(text[], boolean), cf_oauth_room(uuid, text[], integer),
  cf_oauth_connect(uuid, uuid, text, text, interval, interval, integer),
  cf_oauth_refresh(text, text, text, text, text, interval, interval) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_oauth_take_code(text), cf_oauth_login(text, text), cf_oauth_end(uuid),
  cf_oauth_end_unlisted(text[], boolean), cf_oauth_room(uuid, text[], integer),
  cf_oauth_connect(uuid, uuid, text, text, interval, interval, integer),
  cf_oauth_refresh(text, text, text, text, text, interval, interval) TO cf_api;
"""

# Stand von 0057, hier um {more} ergänzt
END_ACCESS = """
CREATE OR REPLACE FUNCTION cf_trg_member_end_keys() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE personal_key SET revoked_at = now(), revoked_reason = CASE
      WHEN NEW.status <> 'active' THEN 'member_inactive'
      WHEN NEW.app_blocked_at IS NOT NULL THEN 'app_blocked' ELSE 'app_deletion' END
  WHERE member_id = NEW.id AND revoked_at IS NULL;{more}
  RETURN NULL;
END
$$;
"""
ALSO_OAUTH = """
  -- eine Zustimmung von davor wird auch nach einer Rückkehr nicht mehr zur Verbindung
  DELETE FROM oauth_code WHERE member_id = NEW.id AND connection_id IS NULL;
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = CASE
      WHEN NEW.status <> 'active' THEN 'member_inactive'
      WHEN NEW.app_blocked_at IS NOT NULL THEN 'app_blocked' ELSE 'app_deletion' END
  WHERE member_id = NEW.id AND revoked_at IS NULL;"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(GRANTS)
    op.execute(END_ACCESS.format(more=ALSO_OAUTH))


def downgrade() -> None:
    op.execute(END_ACCESS.format(more=""))
    op.execute("""
DROP FUNCTION cf_oauth_end_unlisted(text[], boolean);
DROP FUNCTION cf_oauth_listed(text, text, text[], boolean);
DROP FUNCTION cf_oauth_end(uuid);
DROP FUNCTION cf_oauth_login(text, text);
DROP FUNCTION cf_oauth_refresh(text, text, text, text, text, interval, interval);
DROP FUNCTION cf_oauth_connect(uuid, uuid, text, text, interval, interval, integer);
DROP FUNCTION cf_oauth_take_code(text);
DROP FUNCTION cf_oauth_room(uuid, text[], integer);
DROP FUNCTION cf_oauth_person(uuid);
DROP FUNCTION cf_oauth_alive(uuid);
DROP TABLE oauth_token;
DROP TABLE oauth_code;
DROP TABLE oauth_connection;""")
