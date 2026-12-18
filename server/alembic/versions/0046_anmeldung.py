"""Anmeldung über clubforge selbst (SPEC-anmeldung, ADR 0003): Anmeldewege, Zuordnung, Link per Mail.

- `auth_provider`: Anmeldewege als Konfiguration (`email` eingebaut, `oidc` beliebig). Login und Manifest lesen ohne
  Mitglieds-Kontext (SELECT für alle), schreiben dürfen nur Vereins-Admins. Das Client-Geheimnis liegt verschlüsselt
  (Fernet, Schlüssel nur in der API).
- `member_identity`: Kennung eines Anmeldewegs → Mitglied. Ersetzt `identity_override` (übernommen als `origin = admin`)
  und übernimmt die gesetzten `member.zitadel_sub` (`origin = source`). `member.zitadel_sub` bleibt die Kennung des von
  clubforge angelegten Zitadel-Kontos (Provisionierung, Löschen bei der Anonymisierung).
- `login_ticket` (Link per Mail, Einmal-Code für App und Desktop, Verknüpfen) und `login_attempt` (Grenzen, jede Anfrage
  zählt) kennt wie `session` nur die API, ohne RLS.
- Startwerte: Weg `email` (alle Adressen der Quelle) und `zitadel` (nur sichtbar, solange Zitadel läuft).

Revision ID: 0046
"""

from alembic import op

revision = "0046"
down_revision = "0045"

SCHEMA = """
CREATE TABLE auth_provider (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,30}$'),
  type text NOT NULL CHECK (type IN ('email', 'oidc')),
  template text NOT NULL DEFAULT 'generic'
    CHECK (template IN ('email', 'google', 'microsoft', 'authentik', 'keycloak', 'zitadel', 'generic')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  icon text NOT NULL DEFAULT 'key' CHECK (icon IN ('mail', 'google', 'microsoft', 'key')),
  issuer text,
  client_id text,
  client_secret_enc text,
  scopes text NOT NULL DEFAULT 'openid email profile',
  extra_params jsonb NOT NULL DEFAULT '{}',
  link_by_email boolean NOT NULL DEFAULT true,
  allowed_domains text[] NOT NULL DEFAULT '{}',
  required_claims jsonb NOT NULL DEFAULT '{}',
  settings jsonb NOT NULL DEFAULT '{}',
  enabled boolean NOT NULL DEFAULT true,
  position smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (type = 'oidc' OR id = 'email'),
  CHECK (type = 'email' OR id <> 'email')
);

CREATE TABLE member_identity (
  id uuid PRIMARY KEY,
  provider text NOT NULL REFERENCES auth_provider(id) ON UPDATE CASCADE ON DELETE CASCADE,
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  member_id uuid NOT NULL REFERENCES member(id),
  email text,
  origin text NOT NULL CHECK (origin IN ('login', 'source', 'admin')),
  by_admin uuid REFERENCES member(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (provider, subject)
);
CREATE INDEX member_identity_member ON member_identity (member_id);

CREATE TABLE login_ticket (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('email', 'grant', 'link')),
  token_hash text UNIQUE,
  code_hash text,
  email text,
  member_id uuid REFERENCES member(id) ON DELETE CASCADE,
  provider text,
  client text NOT NULL DEFAULT 'web' CHECK (client IN ('web', 'native')),
  challenge text,
  state text,
  redirect_uri text,
  next text,
  attempts smallint NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_ticket_email ON login_ticket (email) WHERE used_at IS NULL;

CREATE TABLE login_attempt (
  kind text NOT NULL,
  key_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempt_key ON login_attempt (kind, key_hash, created_at);

-- Zitadel wie bisher mit prompt=login: nach dem Abmelden fragt es erneut, statt still die alte Sitzung zu nehmen
INSERT INTO auth_provider (id, type, template, label, icon, position, settings, extra_params) VALUES
  ('zitadel', 'oidc', 'zitadel', 'Mit Vereinskonto anmelden', 'key', 0, '{}', '{"prompt": "login"}'),
  ('email', 'email', 'email', 'Link per Mail', 'mail', 10, '{"sources": null}', '{}');

INSERT INTO member_identity (id, provider, subject, member_id, origin, by_admin, reason, created_at)
SELECT gen_random_uuid(), 'zitadel', zitadel_sub, member_id, 'admin', by_admin, reason, created_at
FROM identity_override ON CONFLICT DO NOTHING;
INSERT INTO member_identity (id, provider, subject, member_id, email, origin)
SELECT gen_random_uuid(), 'zitadel', zitadel_sub, id, idp_email, 'source' FROM member WHERE zitadel_sub IS NOT NULL
ON CONFLICT DO NOTHING;
DROP TABLE identity_override;
DROP FUNCTION cf_match_member(text, text);
"""

FUNCTIONS = """
-- Zuordnung einer Anmeldung (SPEC-anmeldung § 3): bekannte Kennung, sonst (wenn der Weg es erlaubt) alle Mitglieder
-- mit dieser bestätigten Adresse, je mit der schon hinterlegten Kennung desselben Wegs. Ohne Mitglieds-Kontext.
CREATE FUNCTION cf_match_identity(p_provider text, p_subject text, p_email text, p_by_email boolean)
RETURNS TABLE (id uuid, status text, blocked boolean, by_email boolean, other_subject text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH by_sub AS (
    SELECT m.id, m.status, m.app_blocked_at IS NOT NULL, false, NULL::text
    FROM member_identity i JOIN member m ON m.id = i.member_id
    WHERE i.provider = p_provider AND i.subject = p_subject)
  SELECT * FROM by_sub
  UNION ALL
  SELECT DISTINCT m.id, m.status, m.app_blocked_at IS NOT NULL, true,
         (SELECT i.subject FROM member_identity i WHERE i.member_id = m.id AND i.provider = p_provider
          ORDER BY i.created_at LIMIT 1)
  FROM member_email e JOIN member m ON m.id = e.member_id
  WHERE p_by_email AND coalesce(p_email, '') <> '' AND e.email_normalized = p_email
    AND NOT EXISTS (SELECT 1 FROM by_sub)
$$;
REVOKE ALL ON FUNCTION cf_match_identity(text, text, text, boolean) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_match_identity(text, text, text, boolean) TO cf_api;

-- Kennung festhalten (erste Anmeldung über die Adresse, Verknüpfen im Profil) und den letzten Gebrauch vermerken.
-- Gehört die Kennung schon jemand anderem, ändert sich nichts (die API prüft vorher und meldet identity_taken).
CREATE FUNCTION cf_link_identity(p_provider text, p_subject text, p_member uuid, p_email text, p_origin text)
RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO member_identity AS i (id, provider, subject, member_id, email, origin, last_used_at)
  VALUES (gen_random_uuid(), p_provider, p_subject, p_member, left(p_email, 320), p_origin, now())
  ON CONFLICT (provider, subject) DO UPDATE SET last_used_at = now(), email = coalesce(excluded.email, i.email)
    WHERE i.member_id = excluded.member_id
  RETURNING true
$$;
REVOKE ALL ON FUNCTION cf_link_identity(text, text, uuid, text, text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_link_identity(text, text, uuid, text, text) TO cf_api;

-- Link per Mail (SPEC-anmeldung § 4.2): genau ein aktives Mitglied mit dieser Adresse aus einer erlaubten Quelle
-- (NULL = alle), sonst NULL. Gesperrte bekommen keinen Link.
CREATE FUNCTION cf_email_login_member(p_email text, p_sources text[]) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT CASE WHEN count(*) = 1 AND NOT bool_or(x.blocked) THEN (array_agg(x.id))[1] END
  FROM (SELECT DISTINCT m.id, m.app_blocked_at IS NOT NULL AS blocked
        FROM member_email e JOIN member m ON m.id = e.member_id
        WHERE e.email_normalized = p_email AND m.status = 'active'
          AND (p_sources IS NULL OR e.source = ANY(p_sources))) x
$$;
REVOKE ALL ON FUNCTION cf_email_login_member(text, text[]) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_email_login_member(text, text[]) TO cf_api;
"""

POLICIES = """
REVOKE ALL ON auth_provider, member_identity, login_ticket, login_attempt FROM cf_api, cf_worker, cf_powersync;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth_provider TO cf_api;
GRANT SELECT ON auth_provider TO cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON member_identity TO cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON login_ticket, login_attempt TO cf_api;
GRANT SELECT, DELETE ON login_ticket, login_attempt TO cf_worker;

ALTER TABLE auth_provider ENABLE ROW LEVEL SECURITY;
-- Wege sind öffentlich (Manifest), das Geheimnis verlässt die API nicht
CREATE POLICY auth_provider_select ON auth_provider FOR SELECT TO cf_api USING (true);
CREATE POLICY auth_provider_insert ON auth_provider FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin());
CREATE POLICY auth_provider_update ON auth_provider FOR UPDATE TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY auth_provider_delete ON auth_provider FOR DELETE TO cf_api USING (cf_is_club_admin());

ALTER TABLE member_identity ENABLE ROW LEVEL SECURITY;
CREATE POLICY member_identity_select ON member_identity FOR SELECT TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
CREATE POLICY member_identity_insert ON member_identity FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin());
CREATE POLICY member_identity_update ON member_identity FOR UPDATE TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY member_identity_delete ON member_identity FOR DELETE TO cf_api
  USING (member_id = cf_member() OR cf_is_club_admin());
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    op.execute(POLICIES)


def downgrade() -> None:
    op.execute("""
CREATE TABLE identity_override (
  zitadel_sub text PRIMARY KEY,
  member_id uuid NOT NULL REFERENCES member(id),
  by_admin uuid NOT NULL REFERENCES member(id),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO identity_override (zitadel_sub, member_id, by_admin, reason, created_at)
SELECT subject, member_id, by_admin, reason, created_at FROM member_identity
WHERE provider = 'zitadel' AND origin = 'admin' AND by_admin IS NOT NULL;
ALTER TABLE identity_override ENABLE ROW LEVEL SECURITY;
CREATE POLICY identity_override_select ON identity_override FOR SELECT TO cf_api USING (cf_is_club_admin());
CREATE POLICY identity_override_insert ON identity_override FOR INSERT TO cf_api WITH CHECK (cf_is_club_admin());
CREATE POLICY identity_override_update ON identity_override FOR UPDATE TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
CREATE POLICY identity_override_delete ON identity_override FOR DELETE TO cf_api USING (cf_is_club_admin());
CREATE FUNCTION cf_match_member(p_sub text, p_email text) RETURNS TABLE (id uuid, status text, zitadel_sub text,
                                                                  by_email boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH by_sub AS (
    SELECT m.id, m.status, m.zitadel_sub, false FROM member m WHERE m.zitadel_sub = p_sub
    UNION SELECT m.id, m.status, m.zitadel_sub, false FROM identity_override o JOIN member m ON m.id = o.member_id
          WHERE o.zitadel_sub = p_sub)
  SELECT * FROM by_sub
  UNION ALL
  SELECT DISTINCT m.id, m.status, m.zitadel_sub, true FROM member_email e JOIN member m ON m.id = e.member_id
  WHERE e.email_normalized = p_email AND NOT EXISTS (SELECT 1 FROM by_sub)
$$;
REVOKE ALL ON FUNCTION cf_match_member(text, text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_match_member(text, text) TO cf_api;
DROP FUNCTION cf_email_login_member(text, text[]);
DROP FUNCTION cf_link_identity(text, text, uuid, text, text);
DROP FUNCTION cf_match_identity(text, text, text, boolean);
DROP TABLE login_attempt, login_ticket, member_identity, auth_provider;
""")
