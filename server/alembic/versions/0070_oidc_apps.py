"""clubforge als Anmeldedienst für andere Apps des Vereins (OpenID Connect, docs/apps).

- `oidc_app`: eine App, die der Verein einträgt. Das Geheimnis liegt nur als SHA-256 vor, die API kann es nicht lesen.
- `oidc_app_role`: Rollen in der App. Wer sie hat, bestimmt die Freigabe wie bei Plugins: `access_grant` kennt dafür die
  Ziele `app` und `app_role`.
- `oidc_subject`: zufällige Kennung je App und Person, dazu, von welchen Angaben sie weiß (`seen_claims`). Mehr als das
  geht nie hinaus (`cf_oidc_claims`): Schaltet der Verein eine Angabe dazu, wartet sie auf den nächsten Hinweis.
- `oidc_code`: Einmal-Code, eine Minute gültig. `oidc_login`: eine Anmeldung an einer App; ihre ID steht als `sid` im
  ID-Token, damit clubforge sie in der App wieder beenden kann (0071).
- `member_email.confirmed_at`: Die Person hat sich über diese Adresse angemeldet. Adressen aus der Mitgliederquelle sind
  das nicht von selbst, und Apps ordnen Konten danach zu.
- Nichts davon geht in den Sync.

Revision ID: 0070
"""

from alembic import op

revision = "0070"
down_revision = "0069"

SCHEMA = """
CREATE TABLE oidc_app (
  id uuid PRIMARY KEY,
  client_id text NOT NULL UNIQUE,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 200),
  icon text NOT NULL DEFAULT 'app' CHECK (length(icon) <= 20),
  start_url text NOT NULL,
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  post_logout_redirect_uris text[] NOT NULL DEFAULT '{}' CHECK (cardinality(post_logout_redirect_uris) <= 10),
  backchannel_logout_uri text,
  secret_hash text NOT NULL,
  require_pkce boolean NOT NULL DEFAULT true,
  claims text[] NOT NULL DEFAULT '{}' CHECK (claims <@ ARRAY['name', 'email', 'roles', 'groups', 'external_id']),
  unconfirmed_email boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TABLE oidc_app_role (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  key text NOT NULL CHECK (key ~ '^[a-z0-9_-]{1,40}$'),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  UNIQUE (app_id, key)
);

CREATE TABLE oidc_subject (
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  subject text NOT NULL,
  seen_claims text[] NOT NULL DEFAULT '{}',
  seen_at timestamptz NOT NULL DEFAULT now(),
  ask_again boolean NOT NULL DEFAULT false,  -- die Adresse der App hat gewechselt: Hinweis noch einmal zeigen
  PRIMARY KEY (app_id, member_id),
  UNIQUE (app_id, subject)
);
CREATE INDEX ON oidc_subject (member_id);

CREATE TABLE oidc_login (
  id uuid PRIMARY KEY,
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  session_id uuid REFERENCES session(id) ON DELETE SET NULL,
  scope text NOT NULL,
  roles text[] NOT NULL DEFAULT '{}',  -- ausgestellte Rollen: Fällt eine weg, endet die Anmeldung
  token_hash text UNIQUE,  -- Zugang zu userinfo; NULL nach einem zweiten Gebrauch des Codes
  token_expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IN ('app', 'app_off', 'not_allowed', 'role_lost', 'session')),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
CREATE INDEX ON oidc_login (app_id);
CREATE INDEX ON oidc_login (member_id);
CREATE INDEX ON oidc_login (session_id);

CREATE TABLE oidc_code (
  id uuid PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  app_id uuid NOT NULL REFERENCES oidc_app(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  challenge text,
  nonce text,
  scope text NOT NULL,
  auth_time timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  reused_at timestamptz,
  login_id uuid REFERENCES oidc_login(id) ON DELETE SET NULL
);
CREATE INDEX ON oidc_code (app_id);
CREATE INDEX ON oidc_code (member_id);
CREATE INDEX ON oidc_code (session_id);
CREATE INDEX ON oidc_code (login_id);

ALTER TABLE member_email ADD COLUMN confirmed_at timestamptz;

ALTER TABLE oidc_app ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_app_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_subject ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_login ENABLE ROW LEVEL SECURITY;
ALTER TABLE oidc_code ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON oidc_app, oidc_app_role, oidc_subject, oidc_login, oidc_code FROM cf_powersync, cf_api;
GRANT SELECT (id, client_id, name, description, icon, start_url, redirect_uris, post_logout_redirect_uris,
              backchannel_logout_uri, require_pkce, claims, unconfirmed_email, enabled, created_at, updated_at,
              deleted_at) ON oidc_app TO cf_api;
GRANT INSERT ON oidc_app TO cf_api;
GRANT UPDATE (name, description, icon, start_url, redirect_uris, post_logout_redirect_uris, backchannel_logout_uri,
              secret_hash, require_pkce, claims, unconfirmed_email, enabled, updated_at, deleted_at)
  ON oidc_app TO cf_api;
GRANT SELECT, INSERT, DELETE ON oidc_app_role TO cf_api;
GRANT UPDATE (label) ON oidc_app_role TO cf_api;
GRANT SELECT, INSERT ON oidc_subject TO cf_api;
GRANT UPDATE (seen_claims, seen_at, ask_again) ON oidc_subject TO cf_api;
GRANT SELECT (id, app_id, member_id, roles, created_at, ended_at, ended_reason) ON oidc_login TO cf_api;
GRANT INSERT ON oidc_code TO cf_api;
CREATE POLICY oidc_app_admin ON oidc_app TO cf_api USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY oidc_app_role_admin ON oidc_app_role TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY oidc_subject_own ON oidc_subject TO cf_api
  USING (member_id = cf_member()) WITH CHECK (member_id = cf_member());
CREATE POLICY oidc_login_select ON oidc_login FOR SELECT TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY oidc_code_insert ON oidc_code FOR INSERT TO cf_api
  WITH CHECK (member_id = cf_member() AND used_at IS NULL AND login_id IS NULL);
"""

# Die beiden Regeln ohne eigenen Namen heißen je nach Reihenfolge; deshalb über ihren Inhalt suchen
ACCESS_UP = """
DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'access_grant'::regclass
             AND (contype = 'u' OR (contype = 'c' AND pg_get_constraintdef(oid) LIKE '%target%')) LOOP
    EXECUTE format('ALTER TABLE access_grant DROP CONSTRAINT %I', c.conname);
  END LOOP;
END
$$;
ALTER TABLE access_grant
  ADD COLUMN app_id uuid REFERENCES oidc_app(id) ON DELETE CASCADE,
  ADD COLUMN app_role_id uuid REFERENCES oidc_app_role(id) ON DELETE CASCADE,
  ADD CONSTRAINT access_grant_target_check CHECK (target IN (
    'plugin', 'app', 'app_role', 'personal:read', 'personal:write', 'personal:people', 'personal:publish')),
  ADD CONSTRAINT access_grant_object_check CHECK ((target = 'plugin') = (plugin_id IS NOT NULL)
    AND (target = 'app') = (app_id IS NOT NULL) AND (target = 'app_role') = (app_role_id IS NOT NULL)),
  ADD CONSTRAINT access_grant_once UNIQUE NULLS NOT DISTINCT
    (target, plugin_id, app_id, app_role_id, subject_type, club_role, rudel_id, member_id);
CREATE INDEX ON access_grant (app_id);
CREATE INDEX ON access_grant (app_role_id);
"""

ACCESS_DOWN = """
DELETE FROM access_grant WHERE target IN ('app', 'app_role');
ALTER TABLE access_grant DROP CONSTRAINT access_grant_once, DROP CONSTRAINT access_grant_object_check,
  DROP CONSTRAINT access_grant_target_check, DROP COLUMN app_id, DROP COLUMN app_role_id,
  ADD CONSTRAINT access_grant_target_check
    CHECK (target IN ('plugin', 'personal:read', 'personal:write', 'personal:people', 'personal:publish')),
  ADD CONSTRAINT access_grant_check CHECK ((target = 'plugin') = (plugin_id IS NOT NULL)),
  ADD UNIQUE NULLS NOT DISTINCT (target, plugin_id, subject_type, club_role, rudel_id, member_id);
"""

# Stand von 0055; `p_plugin` ist hier die Kennung des Ziels, gleich welcher Art (Parameter lassen sich nicht umbenennen)
MAY_USE = """
CREATE OR REPLACE FUNCTION cf_may_use(p_target text, p_plugin uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM member m JOIN access_grant g ON g.target = p_target AND {object} IS NOT DISTINCT FROM p_plugin
    WHERE m.id = p_member AND m.status = 'active' AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL
      AND CASE g.subject_type
        WHEN 'everyone' THEN true
        WHEN 'club_admins' THEN m.is_club_admin
        WHEN 'club_role' THEN EXISTS (
          SELECT 1 FROM member_role mr WHERE mr.club_role_id = g.club_role AND mr.member_id = m.id)
        WHEN 'rudel' THEN EXISTS (
          SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
          WHERE rm.rudel_id = g.rudel_id AND rm.member_id = m.id
            AND r.visibility <> 'private' AND r.archived_at IS NULL)
        WHEN 'member' THEN g.member_id = m.id
        ELSE false END)
$$;
"""

FUNCTIONS = """
-- Bestätigt ist eine Adresse, über die sich die Person angemeldet hat: Link per Mail oder ein Anbieter, dem der Verein
-- bei Adressen glaubt (`link_by_email`)
CREATE FUNCTION cf_confirm_email(p_member uuid, p_email text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE member_email SET confirmed_at = now() WHERE member_id = p_member AND email_normalized = p_email
$$;

-- App zu einer `client_id`, noch ohne Anmeldung
CREATE FUNCTION cf_oidc_app(p_client text)
RETURNS TABLE (id uuid, name text, start_url text, redirect_uris text[], post_logout_redirect_uris text[],
               require_pkce boolean, claims text[], enabled boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.name, a.start_url, a.redirect_uris, a.post_logout_redirect_uris, a.require_pkce, a.claims, a.enabled
  FROM oidc_app a WHERE a.client_id = p_client AND a.deleted_at IS NULL
$$;

-- App, die sich mit ihrem Geheimnis ausweist
CREATE FUNCTION cf_oidc_client(p_client text, p_secret_hash text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id FROM oidc_app a
  WHERE a.client_id = p_client AND a.secret_hash = p_secret_hash AND a.deleted_at IS NULL AND a.enabled
$$;

CREATE FUNCTION cf_oidc_roles(p_app uuid, p_member uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(array_agg(r.key ORDER BY r.key), '{}') FROM oidc_app_role r
  WHERE r.app_id = p_app AND cf_may_use('app_role', r.id, p_member)
$$;

-- Was die App über die Person erfährt, höchstens `p_claims`. Eine Adresse, die auch einem anderen aktiven Mitglied
-- gehört, geht nie hinaus: Manche Apps ordnen Konten darüber zu.
CREATE FUNCTION cf_oidc_claims(p_app uuid, p_member uuid, p_claims text[]) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT jsonb_strip_nulls(jsonb_build_object(
    'name', CASE WHEN 'name' = ANY(p.c) THEN m.display_name END,
    'email', e.email_normalized,
    'email_verified', CASE WHEN e.email_normalized IS NOT NULL THEN e.confirmed_at IS NOT NULL END,
    'roles', CASE WHEN 'roles' = ANY(p.c) THEN to_jsonb(cf_oidc_roles(a.id, m.id)) END,
    'groups', CASE WHEN 'groups' = ANY(p.c) THEN (
      SELECT coalesce(jsonb_agg(r.id ORDER BY r.id), '[]') FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
      WHERE rm.member_id = m.id AND r.visibility <> 'private' AND r.archived_at IS NULL
        AND r.kind <> 'all_members') END,
    'external_id', CASE WHEN 'external_id' = ANY(p.c) THEN m.external_id END))
  FROM oidc_app a CROSS JOIN LATERAL (SELECT ARRAY(SELECT unnest(a.claims) INTERSECT SELECT unnest(p_claims)) AS c) p
  JOIN member m ON m.id = p_member
  LEFT JOIN LATERAL (
    SELECT x.email_normalized, x.confirmed_at FROM member_email x
    WHERE 'email' = ANY(p.c) AND x.member_id = m.id AND (x.confirmed_at IS NOT NULL OR a.unconfirmed_email)
      AND NOT EXISTS (SELECT 1 FROM member_email o JOIN member om ON om.id = o.member_id
                      WHERE o.email_normalized = x.email_normalized AND o.member_id <> m.id AND om.status = 'active')
    ORDER BY x.confirmed_at IS NULL, x.priority LIMIT 1) e ON true
  WHERE a.id = p_app
$$;

-- Für den Hinweis vor der ersten Anmeldung: die eigenen Angaben, die an diese App gingen
CREATE FUNCTION cf_oidc_preview(p_app uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_oidc_claims(a.id, cf_member(), a.claims) FROM oidc_app a
  WHERE a.id = p_app AND cf_may_use('app', a.id, cf_member())
$$;

-- Menü „Apps“
CREATE FUNCTION cf_my_apps()
RETURNS TABLE (id uuid, name text, description text, icon text, start_url text, claims text[],
               seen_claims text[], last_login timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT a.id, a.name, a.description, a.icon, a.start_url, a.claims, s.seen_claims,
         (SELECT max(l.created_at) FROM oidc_login l WHERE l.app_id = a.id AND l.member_id = cf_member())
  FROM oidc_app a LEFT JOIN oidc_subject s ON s.app_id = a.id AND s.member_id = cf_member()
  WHERE a.enabled AND a.deleted_at IS NULL AND cf_may_use('app', a.id, cf_member())
  ORDER BY lower(a.name), a.id
$$;

-- Code einlösen, erster Schritt: Nur die App, für die er ausgestellt ist, verbraucht ihn, auch mit falschen Angaben.
-- Ein zweites Mal nimmt der ersten Anmeldung ihr Zugangstoken.
CREATE FUNCTION cf_oidc_take_code(p_app uuid, p_hash text)
RETURNS TABLE (code_id uuid, state text, redirect_uri text, challenge text, member_id uuid, login_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c oidc_code;
BEGIN
  SELECT * INTO c FROM oidc_code o WHERE o.code_hash = p_hash AND o.app_id = p_app FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  code_id := c.id; redirect_uri := c.redirect_uri; challenge := c.challenge; member_id := c.member_id;
  login_id := c.login_id;
  state := CASE WHEN c.used_at IS NOT NULL THEN 'reused' WHEN c.expires_at <= now() THEN 'expired' ELSE 'ok' END;
  IF state = 'reused' THEN
    UPDATE oidc_login l SET token_hash = NULL WHERE l.id = c.login_id;
    -- Nur der erste Versuch steht im Protokoll, sonst füllte es jemand mit einem alten Code
    IF c.reused_at IS NULL THEN UPDATE oidc_code o SET reused_at = now() WHERE o.id = c.id;
    ELSE login_id := NULL; END IF;
  ELSE
    UPDATE oidc_code o SET used_at = now() WHERE o.id = c.id;
  END IF;
  RETURN NEXT;
END
$$;

-- Wovon eine Person weiß, gilt nur, solange es so bleibt: Eine abgeschaltete Angabe ist vergessen und braucht später
-- einen neuen Hinweis, ebenso eine neue Adresse, denn dorthin gehen die Angaben.
CREATE FUNCTION cf_trg_oidc_app_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE moved boolean;
BEGIN
  SELECT EXISTS (SELECT split_part(u, '/', 3) FROM unnest(NEW.redirect_uris) u
                 EXCEPT SELECT split_part(u, '/', 3) FROM unnest(OLD.redirect_uris) u) INTO moved;
  UPDATE oidc_subject s SET ask_again = s.ask_again OR moved,
    seen_claims = ARRAY(SELECT x FROM unnest(s.seen_claims) x WHERE x = ANY (NEW.claims) ORDER BY 1)
  WHERE s.app_id = NEW.id AND (moved OR NOT s.seen_claims <@ NEW.claims);
  RETURN NULL;
END
$$;
CREATE TRIGGER oidc_app_notice AFTER UPDATE OF claims, redirect_uris ON oidc_app
  FOR EACH ROW EXECUTE FUNCTION cf_trg_oidc_app_notice();

-- Zweiter Schritt: die Anmeldung. Ohne Zeile darf die Person die App inzwischen nicht mehr nutzen oder hat sich
-- abgemeldet. Sperren in der Reihenfolge `member`, `session`: Austritt und Abmelden warten und sehen die neue Zeile.
CREATE FUNCTION cf_oidc_connect(p_code uuid, p_login uuid, p_token text, p_ttl interval)
RETURNS TABLE (subject text, nonce text, scope text, auth_time timestamptz, claims jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE c oidc_code; s oidc_subject;
BEGIN
  SELECT * INTO c FROM oidc_code o WHERE o.id = p_code;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM member m WHERE m.id = c.member_id FOR SHARE;
  PERFORM 1 FROM session x WHERE x.id = c.session_id AND x.revoked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO c FROM oidc_code o WHERE o.id = p_code AND o.used_at IS NOT NULL AND o.login_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM 1 FROM oidc_app a WHERE a.id = c.app_id AND a.enabled AND a.deleted_at IS NULL
    AND cf_may_use('app', a.id, c.member_id);
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO s FROM oidc_subject x WHERE x.app_id = c.app_id AND x.member_id = c.member_id;
  IF NOT FOUND THEN RETURN; END IF;
  subject := s.subject; nonce := c.nonce; scope := c.scope; auth_time := c.auth_time;
  claims := cf_oidc_claims(c.app_id, c.member_id, s.seen_claims);
  INSERT INTO oidc_login (id, app_id, member_id, session_id, scope, roles, token_hash, token_expires_at)
    VALUES (p_login, c.app_id, c.member_id, c.session_id, c.scope,
            ARRAY(SELECT jsonb_array_elements_text(coalesce(claims->'roles', '[]'))), p_token, now() + p_ttl);
  UPDATE oidc_code o SET login_id = p_login WHERE o.id = c.id;
  RETURN NEXT;
END
$$;

-- userinfo: jedes Mal neu berechnet und geprüft
CREATE FUNCTION cf_oidc_userinfo(p_token text) RETURNS TABLE (subject text, scope text, claims jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT s.subject, l.scope, cf_oidc_claims(l.app_id, l.member_id, s.seen_claims)
  FROM oidc_login l JOIN oidc_app a ON a.id = l.app_id AND a.enabled AND a.deleted_at IS NULL
  JOIN oidc_subject s ON s.app_id = l.app_id AND s.member_id = l.member_id
  JOIN session x ON x.id = l.session_id AND x.revoked_at IS NULL
  WHERE l.token_hash = p_token AND l.token_expires_at > now() AND l.ended_at IS NULL
    AND cf_may_use('app', l.app_id, l.member_id)
$$;

-- Die App meldet die Person ab (gültiges ID-Token als Beleg)
CREATE FUNCTION cf_oidc_logout(p_app uuid, p_login uuid, p_subject text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE oidc_login l SET ended_at = now(), ended_reason = 'app' FROM oidc_subject s
  WHERE l.id = p_login AND l.app_id = p_app AND l.ended_at IS NULL AND s.app_id = l.app_id
    AND s.member_id = l.member_id AND s.subject = p_subject;
  RETURN FOUND;
END
$$;

-- Austritt, App-Sperre, gelöschtes App-Konto und „Alle Sitzungen beenden“ (über die Sitzung): offene Codes sofort weg
CREATE FUNCTION cf_trg_member_end_oidc() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  DELETE FROM oidc_code WHERE member_id = NEW.id AND login_id IS NULL;
  RETURN NULL;
END
$$;
CREATE TRIGGER member_end_oidc AFTER UPDATE OF status, app_blocked_at, app_deletion_at ON member FOR EACH ROW
  WHEN (NEW.status <> 'active' OR NEW.app_blocked_at IS NOT NULL OR NEW.app_deletion_at IS NOT NULL)
  EXECUTE FUNCTION cf_trg_member_end_oidc();

REVOKE ALL ON FUNCTION cf_confirm_email(uuid, text), cf_oidc_app(text), cf_oidc_client(text, text),
  cf_oidc_roles(uuid, uuid), cf_oidc_claims(uuid, uuid, text[]), cf_oidc_preview(uuid), cf_my_apps(),
  cf_oidc_take_code(uuid, text), cf_oidc_connect(uuid, uuid, text, interval), cf_oidc_userinfo(text),
  cf_oidc_logout(uuid, uuid, text), cf_trg_member_end_oidc(),
  cf_trg_oidc_app_notice() FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_confirm_email(uuid, text), cf_oidc_app(text), cf_oidc_client(text, text),
  cf_oidc_preview(uuid), cf_my_apps(), cf_oidc_take_code(uuid, text),
  cf_oidc_connect(uuid, uuid, text, interval), cf_oidc_userinfo(text), cf_oidc_logout(uuid, uuid, text) TO cf_api;
GRANT EXECUTE ON FUNCTION cf_oidc_roles(uuid, uuid) TO cf_worker;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(ACCESS_UP)
    op.execute(MAY_USE.format(object="coalesce(g.plugin_id, g.app_id, g.app_role_id)"))
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("""
DROP TRIGGER member_end_oidc ON member;
DROP TRIGGER oidc_app_notice ON oidc_app;
DROP FUNCTION cf_trg_oidc_app_notice();
DROP FUNCTION cf_trg_member_end_oidc();
DROP FUNCTION cf_oidc_logout(uuid, uuid, text);
DROP FUNCTION cf_oidc_userinfo(text);
DROP FUNCTION cf_oidc_connect(uuid, uuid, text, interval);
DROP FUNCTION cf_oidc_take_code(uuid, text);
DROP FUNCTION cf_my_apps();
DROP FUNCTION cf_oidc_preview(uuid);
DROP FUNCTION cf_oidc_claims(uuid, uuid, text[]);
DROP FUNCTION cf_oidc_roles(uuid, uuid);
DROP FUNCTION cf_oidc_client(text, text);
DROP FUNCTION cf_oidc_app(text);
DROP FUNCTION cf_confirm_email(uuid, text);""")
    op.execute(MAY_USE.format(object="g.plugin_id"))
    op.execute(ACCESS_DOWN)
    op.execute("""
ALTER TABLE member_email DROP COLUMN confirmed_at;
DROP TABLE oidc_code;
DROP TABLE oidc_login;
DROP TABLE oidc_subject;
DROP TABLE oidc_app_role;
DROP TABLE oidc_app;""")
