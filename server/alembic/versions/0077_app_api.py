"""Apps handeln im Namen der angemeldeten Person an der persönlichen API (docs/apps).

- `oidc_app.api_rights`: was die App höchstens darf; ohne Angabe nichts. `oidc_subject.api_rights`: was die Person
  erlaubt hat. Beides schrumpft, sobald die Verwaltung ein Recht streicht, und braucht danach eine neue Zustimmung.
- Ein Zugriff ist eine Zeile in `oauth_connection` wie bei Assistenten, mit denselben Token und derselben Prüfung auf
  doppelten Gebrauch. `app_id` unterscheidet: Die Liste zugelassener Server und die Grenze von zehn Verbindungen gelten
  nur für Assistenten, ihre `client_id` ist eine Adresse.
- Er gehört zu einer Anmeldung bei der App (`login_id`), endet mit ihr und nach 30 Tagen. Dann räumt auch die
  Aufbewahrung die Anmeldung weg.
- Bei jeder Anfrage zählt der Stand der App (`cf_oidc_api_open`), nicht erst, wenn der Worker nachgesehen hat.
- Sperren: `oidc_app`, `oidc_subject`, `oidc_login`, `oauth_connection`, in dieser Reihenfolge. Die Anmeldung in
  `cf_oidc_api_connect` ist eben erst in derselben Transaktion entstanden, auf sie wartet niemand.

Revision ID: 0077
"""

from alembic import op

revision = "0077"
down_revision = "0076"

RIGHTS = "ARRAY['read', 'write', 'people', 'publish']"

SCHEMA = f"""
ALTER TABLE oidc_app ADD COLUMN api_rights text[] NOT NULL DEFAULT '{{}}' CHECK (api_rights <@ {RIGHTS});
ALTER TABLE oidc_subject ADD COLUMN api_rights text[] NOT NULL DEFAULT '{{}}' CHECK (api_rights <@ {RIGHTS});
ALTER TABLE oidc_code ADD COLUMN api_rights text[] NOT NULL DEFAULT '{{}}' CHECK (api_rights <@ {RIGHTS});
GRANT SELECT (api_rights), UPDATE (api_rights) ON oidc_app TO cf_api;
-- `api_told`: Glocke und Mail zu dieser Zustimmung sind hinaus
ALTER TABLE oidc_subject ADD COLUMN api_told boolean NOT NULL DEFAULT false;
GRANT UPDATE (api_rights, api_told) ON oidc_subject TO cf_api;

ALTER TABLE oauth_connection
  ADD COLUMN app_id uuid REFERENCES oidc_app(id) ON DELETE CASCADE,
  ADD COLUMN login_id uuid UNIQUE REFERENCES oidc_login(id) ON DELETE CASCADE,
  ADD CONSTRAINT oauth_connection_app_check CHECK ((app_id IS NULL) = (login_id IS NULL)),
  DROP CONSTRAINT oauth_connection_revoked_reason_check,
  ADD CONSTRAINT oauth_connection_revoked_reason_check CHECK (revoked_reason IN (
    'self', 'club_admin', 'member_inactive', 'app_blocked', 'app_deletion', 'token_reuse', 'not_allowed',
    'login_ended'));
CREATE INDEX ON oauth_connection (app_id);
GRANT SELECT (app_id, login_id) ON oauth_connection TO cf_api;
"""

FUNCTIONS = """
-- Darf die App für diese Anmeldung noch handeln? Wie `cf_oidc_userinfo`, dazu die Zustimmung.
CREATE FUNCTION cf_oidc_api_open(p_login uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM oidc_login l JOIN oidc_app a ON a.id = l.app_id AND a.enabled AND a.deleted_at IS NULL
    JOIN session x ON x.id = l.session_id AND x.revoked_at IS NULL
    WHERE l.id = p_login AND l.ended_at IS NULL AND l.created_at > now() - interval '30 days'
      AND cf_may_use('app', l.app_id, l.member_id))
$$;

-- Was die App höchstens darf; `oidc_app` selbst lesen nur Vereins-Admins
CREATE FUNCTION cf_oidc_api_rights(p_app uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT api_rights FROM oidc_app WHERE id = p_app
$$;

-- Nach `cf_oidc_connect`, in derselben Transaktion: der Zugriff zur eben entstandenen Anmeldung. Ohne Zeile hat die
-- Person nichts erlaubt, oder die Verwaltung hat es inzwischen gestrichen.
CREATE FUNCTION cf_oidc_api_connect(p_login uuid, p_connection uuid, p_resource text, p_access text, p_refresh text,
                                    p_access_ttl interval)
RETURNS TABLE (member_id uuid, rights text[], first boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE l oidc_login; a oidc_app; s oidc_subject; back text; r text[]; ends timestamptz;
BEGIN
  SELECT * INTO l FROM oidc_login x WHERE x.id = p_login FOR UPDATE;
  IF NOT FOUND OR NOT cf_oidc_api_open(l.id) THEN RETURN; END IF;
  -- hält eine Änderung der Rechte auf, bis die Verbindung steht: Ihr Trigger soll sie nicht verpassen
  SELECT * INTO a FROM oidc_app x WHERE x.id = l.app_id FOR SHARE;
  -- und beendet die Person den Zugriff gerade, zählt das: `cf_oidc_api_end` sieht diese Anmeldung noch nicht
  SELECT * INTO s FROM oidc_subject x WHERE x.app_id = l.app_id AND x.member_id = l.member_id FOR UPDATE;
  SELECT split_part(split_part(c.redirect_uri, '/', 3), ':', 1),
         ARRAY(SELECT unnest(c.api_rights) INTERSECT SELECT unnest(a.api_rights)
               INTERSECT SELECT unnest(s.api_rights) ORDER BY 1)
    INTO back, r FROM oidc_code c WHERE c.login_id = l.id;
  IF coalesce(cardinality(r), 0) = 0 THEN RETURN; END IF;
  first := NOT s.api_told;
  UPDATE oidc_subject x SET api_told = true WHERE x.app_id = a.id AND x.member_id = l.member_id AND first;
  ends := l.created_at + interval '30 days';
  INSERT INTO oauth_connection (id, member_id, client_id, client_name, redirect_host, rights, resource, expires_at,
                                app_id, login_id)
    VALUES (p_connection, l.member_id, a.client_id, a.name, back, r, p_resource, ends, a.id, l.id);
  INSERT INTO oauth_token (token_hash, connection_id, kind, expires_at)
    VALUES (p_access, p_connection, 'access', now() + p_access_ttl), (p_refresh, p_connection, 'refresh', ends);
  member_id := l.member_id; rights := r;
  RETURN NEXT;
END
$$;

-- Die Person trennt eine App: alle Zugriffe weg, auch einer, dessen Code noch offen ist, und die Zustimmung vergessen.
CREATE FUNCTION cf_oidc_api_end(p_app uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer;
BEGIN
  UPDATE oidc_subject SET api_rights = '{}', api_told = false WHERE app_id = p_app AND member_id = cf_member();
  PERFORM 1 FROM oidc_login WHERE app_id = p_app AND member_id = cf_member() ORDER BY id FOR UPDATE;
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'self'
    WHERE app_id = p_app AND member_id = cf_member() AND revoked_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Endet die Anmeldung oder kam ihr Code ein zweites Mal (dann ist `token_hash` leer, 0070), endet der Zugriff.
CREATE FUNCTION cf_trg_oidc_login_api() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE oauth_connection SET revoked_at = now(),
    revoked_reason = CASE WHEN NEW.ended_at IS NULL THEN 'token_reuse' ELSE 'login_ended' END
  WHERE login_id = NEW.id AND revoked_at IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER oidc_login_api AFTER UPDATE OF ended_at, token_hash ON oidc_login FOR EACH ROW
  WHEN ((OLD.ended_at IS NULL AND NEW.ended_at IS NOT NULL)
        OR (OLD.token_hash IS NOT NULL AND NEW.token_hash IS NULL))
  EXECUTE FUNCTION cf_trg_oidc_login_api();

-- Ein gestrichenes Recht ist vergessen: Kommt es später wieder, fragt clubforge die Person neu. Zugriffe, die es
-- hatten, enden, statt still zu schrumpfen; die App schickt die Person dann zur Anmeldung.
CREATE FUNCTION cf_trg_oidc_app_api() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE oidc_subject s SET api_rights = ARRAY(SELECT x FROM unnest(s.api_rights) x WHERE x = ANY (NEW.api_rights)
                                               ORDER BY 1)
  WHERE s.app_id = NEW.id AND NOT s.api_rights <@ NEW.api_rights;
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'not_allowed'
  WHERE app_id = NEW.id AND revoked_at IS NULL AND NOT rights <@ NEW.api_rights;
  RETURN NULL;
END
$$;
CREATE TRIGGER oidc_app_api AFTER UPDATE OF api_rights ON oidc_app FOR EACH ROW
  WHEN (NOT OLD.api_rights <@ NEW.api_rights) EXECUTE FUNCTION cf_trg_oidc_app_api();

REVOKE ALL ON FUNCTION cf_oidc_api_open(uuid), cf_oidc_api_connect(uuid, uuid, text, text, text, interval),
  cf_oidc_api_end(uuid), cf_oidc_api_rights(uuid), cf_trg_oidc_login_api(), cf_trg_oidc_app_api()
  FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_oidc_api_connect(uuid, uuid, text, text, text, interval), cf_oidc_api_end(uuid),
  cf_oidc_api_rights(uuid) TO cf_api;
"""

# Stand von 0062, ergänzt um die Stellen in Klammern
REPLACED = """
CREATE OR REPLACE FUNCTION cf_oauth_room(p_page uuid, p_rights text[], p_max integer) RETURNS text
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
  SELECT (SELECT count(*) FROM oauth_connection WHERE member_id = cf_member(){only} AND revoked_at IS NULL
            AND expires_at > now())
       + (SELECT count(*) FROM oauth_code WHERE member_id = cf_member() AND used_at IS NULL AND expires_at > now())
    INTO n;
  RETURN CASE WHEN n >= p_max THEN 'full' ELSE 'ok' END;
END
$$;

CREATE OR REPLACE FUNCTION cf_oauth_connect(p_code uuid, p_connection uuid, p_access text, p_refresh text,
                                 p_access_ttl interval, p_refresh_ttl interval, p_max integer)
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
  IF (SELECT count(*) FROM oauth_connection o WHERE o.member_id = who{only_o} AND o.revoked_at IS NULL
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

CREATE OR REPLACE FUNCTION cf_oauth_refresh(p_hash text, p_client text, p_resource text, p_access text, p_refresh text,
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
  state := CASE WHEN c.revoked_at IS NOT NULL OR NOT cf_oauth_alive(c.member_id){gone} THEN 'revoked'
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
             (p_refresh, c.id, 'refresh', {until}, p_hash);
    UPDATE oauth_connection o SET expires_at = {until} WHERE o.id = c.id;
  END IF;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION cf_oauth_login(p_hash text, p_resource text)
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
  redirect_host := c.redirect_host; granted := '{{}}'; used := 0;
  state := CASE WHEN c.revoked_at IS NOT NULL OR NOT cf_oauth_alive(c.member_id){gone} THEN 'revoked'
                WHEN ends <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'ok' THEN
    UPDATE oauth_token x SET used_at = now() WHERE x.token_hash = p_hash AND x.used_at IS NULL;
    UPDATE oauth_connection o SET last_used_at = now(), use_count = o.use_count + 1,
      rate_count = CASE WHEN o.rate_window > now() - interval '1 minute' THEN o.rate_count + 1 ELSE 1 END,
      rate_window = CASE WHEN o.rate_window > now() - interval '1 minute' THEN o.rate_window ELSE now() END
    WHERE o.id = c.id RETURNING o.rate_count INTO used;
    granted := ARRAY(SELECT r FROM unnest(c.rights) r
                     WHERE {granted}cf_may_use('personal:' || r, NULL, c.member_id) ORDER BY r);
  END IF;
  RETURN NEXT;
END
$$;

CREATE OR REPLACE FUNCTION cf_oauth_end_unlisted(p_hosts text[], p_local boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE n integer;
BEGIN
  IF NOT cf_is_club_admin() THEN RAISE EXCEPTION 'nur Vereins-Admins' USING ERRCODE = '42501'; END IF;
  DELETE FROM oauth_code WHERE used_at IS NULL AND NOT cf_oauth_listed(client_id, redirect_host, p_hosts, p_local);
  UPDATE oauth_connection SET revoked_at = now(), revoked_reason = 'not_allowed'
    WHERE revoked_at IS NULL{only} AND expires_at > now()
      AND NOT cf_oauth_listed(client_id, redirect_host, p_hosts, p_local);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
"""
BEFORE = {"only": "", "only_o": "", "gone": "", "until": "now() + p_refresh_ttl", "granted": ""}
APPS = {"only": " AND app_id IS NULL", "only_o": " AND o.app_id IS NULL",
        "gone": "\n                  OR (c.app_id IS NOT NULL AND NOT cf_oidc_api_open(c.login_id))",
        # eine App bleibt bei den 30 Tagen ihrer Anmeldung
        "until": "CASE WHEN c.app_id IS NULL THEN now() + p_refresh_ttl ELSE c.expires_at END",
        # Was eine App darf, legt die Verwaltung an der App fest, nicht bei den Freigaben für Keys und Assistenten
        "granted": "c.app_id IS NOT NULL OR "}


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(REPLACED.format(**APPS))


def downgrade() -> None:
    op.execute("DELETE FROM oauth_connection WHERE app_id IS NOT NULL")
    op.execute(REPLACED.format(**BEFORE))
    op.execute("""
DROP TRIGGER oidc_app_api ON oidc_app;
DROP TRIGGER oidc_login_api ON oidc_login;
DROP FUNCTION cf_trg_oidc_app_api();
DROP FUNCTION cf_trg_oidc_login_api();
DROP FUNCTION cf_oidc_api_end(uuid);
DROP FUNCTION cf_oidc_api_rights(uuid);
DROP FUNCTION cf_oidc_api_connect(uuid, uuid, text, text, text, interval);
DROP FUNCTION cf_oidc_api_open(uuid);
ALTER TABLE oauth_connection DROP CONSTRAINT oauth_connection_app_check,
  DROP CONSTRAINT oauth_connection_revoked_reason_check, DROP COLUMN login_id, DROP COLUMN app_id,
  ADD CONSTRAINT oauth_connection_revoked_reason_check CHECK (revoked_reason IN (
    'self', 'club_admin', 'member_inactive', 'app_blocked', 'app_deletion', 'token_reuse', 'not_allowed'));
ALTER TABLE oidc_code DROP COLUMN api_rights;
ALTER TABLE oidc_subject DROP COLUMN api_rights, DROP COLUMN api_told;
ALTER TABLE oidc_app DROP COLUMN api_rights;""")
