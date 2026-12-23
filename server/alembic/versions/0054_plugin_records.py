"""Plugin-System, Sammlungen (ADR 0004, Schnittstellen § 2): eigene Datensätze der Plugins.

- `plugin_record` trägt Sammlungen mit `sync: false`, nur online über REST und nie im Sync. Sammlungen mit `sync: true`
  liegen in `extension_record` (`namespace` = Plugin, `type` = Sammlung, `key` = ID des Datensatzes).
- `cf_plugin_may` ist die Regel für beide, aus dem Manifest der aktiven Fassung: `read`, `write`, `create` (wie
  `write`, dazu muss die Person beim Recht `author` den Besitzer sehen) und `delete` (wie `write`, Eigenes immer).
  Private Gruppen und Termine gibt es für ein Plugin nicht, auch nicht über eine Person, die sie sieht. Ohne
  `p_owner_id` (außer beim Verein) heißt die Antwort „an irgendeinem Besitzer“. Dieselbe Regel rechnet
  `authz.Visibility.plugin_may`.
- `plugin.groups_bound`: Ist das Plugin auf Gruppen beschränkt? Ein eigener Zustand, nicht aus Rechten und Auswahl
  abgeleitet: Sonst höbe eine Fassung mit weniger Rechten oder das Löschen der letzten Gruppe die Beschränkung still
  auf. Neue Plugins sind beschränkt; nur ein Vereins-Admin hebt es ausdrücklich auf. Beschränkt ohne Gruppe heißt
  nirgends.
- Die Beschränkung (`cf_plugin_groups`) begrenzt nur `create` und `write`: Was schon da ist, bleibt lesbar und löschbar.
  Eine Plugin-Rolle ersetzt die Mitgliedschaft, nie die Freigabe.
- `from_form`: Die verfassende Person hat den Datensatz selbst über ein Formular der App geschickt. Nur dann erfährt der
  Dienst ihre Kennung ohne eigene Zustimmung.
- Verfasser:in und Besitzer ändern sich nie: cf_api darf nur Inhalt und Version aktualisieren.
- `cf_ext_submit` schreibt `extension_record` für Personen; dessen Policies bleiben bei Dienstkonten.
- `cf_plugin_own_record`: Wer schreiben, aber nicht lesen darf, sieht seine Zeile unter RLS nicht. Eine wiederholte
  Anfrage muss sie trotzdem wiedererkennen.
- `cf_plugin_subjects` übersetzt viele Mitglieds-IDs auf einmal. Eine Zeile ohne Kennung heißt: Das ist eine Person,
  aber sie lässt sich nicht nennen; die ID darf dann nicht hinaus.
- `extension_record_own` sagt jedem Gerät, welche synchronisierten Datensätze die Person selbst verfasst hat, ohne dass
  `author_id` in einer Abfrage auf `extension_record` steht. Ein Trigger pflegt sie.
- `cf_ext_forget` merkt sich eine gelöschte ID, die der Server noch nicht kennt: Ein `ext.submit`, das danach ankommt,
  darf den Datensatz nicht anlegen (`cf_ext_gone`).
- `extension_record.names_sender`: Die Zeile stammt von einem Plugin mit Identität; wer dort einen Knopf drückt, nennt
  ihm seine Kennung. Nur Trigger setzen es, die App zeigt danach den Hinweis.
- `cf_plugin_known_member`: Eine Kennung aus der Hand des Plugins gilt nur, solange es sie nach unseren Regeln kennt
  (Zustimmung; beim Dienst auch ein eigenes Formular oder ein Knopf, `plugin_subject.acted_at`). Sonst ließe sich ein
  `null` durch Probieren einer Person zuordnen, auch nach einem Widerruf.
- `official`: Die Person hat den Datensatz über eine Rolle oder als Admin angelegt, er zählt nie gegen ihre Grenze, auch
  wenn sie die Rolle abgibt. Nur der Trigger setzt es, beim Anlegen. Es verriete die Rolle: in keine Antwort, keinen
  Webhook, keinen Stream; nur der eigene Export nennt es.
- `unnamed`: Über eine Plugin-Seite ohne Zustimmung angelegt. Solche Zeilen zählen zusammen gegen eine Grenze für alle,
  nie gegen die der Person: An ihr erkannte eine Seite sie wieder. Auch ein späteres Formular nennt sie dort nicht
  (`from_form`). Wie `official` nur per Trigger und nie nach außen.
- `bytes_by`: wer die Zeile angelegt oder zuletzt vergrößert hat; dieser Person zählen ihre Bytes. Zählten sie bei der
  verfassenden, nähme ihr jemand den Platz, der fremde Einträge aufbläht. `bytes_pages`: über eine Seite ohne
  Zustimmung. Auch das nie nach außen.
- Fällt der Besitzer weg, gehen seine Datensätze mit.

Revision ID: 0054
"""

from alembic import op

revision = "0054"
down_revision = "0053"

SCHEMA = """
CREATE TABLE plugin_record (
  id uuid PRIMARY KEY,
  plugin_id uuid NOT NULL REFERENCES plugin(id) ON DELETE CASCADE,
  collection text NOT NULL CHECK (collection ~ '^[a-z][a-z0-9_-]{0,39}$'),
  owner_type text NOT NULL CHECK (owner_type IN ('club', 'rudel', 'event', 'occurrence', 'member')),
  owner_id uuid,
  author_id uuid REFERENCES member(id),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  version integer NOT NULL DEFAULT 1,
  from_form boolean NOT NULL DEFAULT false,
  official boolean NOT NULL DEFAULT false,
  unnamed boolean NOT NULL DEFAULT false,
  bytes_by uuid REFERENCES member(id) ON DELETE SET NULL,
  bytes_pages boolean NOT NULL DEFAULT false,
  bytes integer NOT NULL CHECK (bytes BETWEEN 2 AND 65536),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((owner_type = 'club') = (owner_id IS NULL))
);
-- bytes: Die Grenze je Plugin zählt so nur im Index
CREATE INDEX ON plugin_record (plugin_id, collection, created_at, id) INCLUDE (bytes);
CREATE INDEX ON plugin_record (owner_type, owner_id);
CREATE INDEX ON plugin_record (author_id);
CREATE INDEX ON plugin_record (bytes_by) WHERE bytes_by IS NOT NULL;

ALTER TABLE extension_record
  ADD COLUMN author_id uuid REFERENCES member(id),
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD COLUMN from_form boolean NOT NULL DEFAULT false,
  ADD COLUMN official boolean NOT NULL DEFAULT false,
  ADD COLUMN unnamed boolean NOT NULL DEFAULT false,
  ADD COLUMN bytes_by uuid REFERENCES member(id) ON DELETE SET NULL,
  ADD COLUMN bytes_pages boolean NOT NULL DEFAULT false,
  ADD COLUMN names_sender boolean NOT NULL DEFAULT false;
ALTER TABLE plugin_subject ADD COLUMN acted_at timestamptz;
ALTER TABLE plugin ADD COLUMN groups_bound boolean NOT NULL DEFAULT true;
-- `webhooks._who`: Hat die Person das Kennen seit diesem Ereignis beendet?
CREATE INDEX domain_event_consent ON domain_event (aggregate_id, seq) WHERE type = 'ConsentRevoked';
CREATE INDEX ON extension_record (author_id) WHERE author_id IS NOT NULL;
CREATE INDEX ON extension_record (bytes_by) WHERE bytes_by IS NOT NULL;

CREATE TABLE extension_record_own (
  id uuid PRIMARY KEY REFERENCES extension_record(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id)
);
CREATE INDEX ON extension_record_own (member_id);
"""

# Rechte, zu denen ein Vereins-Admin Gruppen freigibt (`scopes.SCOPES`, `groups=True`; ein Test vergleicht)
GROUP_SCOPES = ("commitments:read", "events:write", "news:write", "chat:write", "chat:mentions")

FUNCTIONS = """
-- Gruppen, auf die ein Plugin beschränkt ist; NULL = nicht beschränkt, leer = nirgends (auch wenn die ausgewählten
-- inzwischen privat, archiviert oder gelöscht sind).
CREATE FUNCTION cf_plugin_groups(p_plugin uuid) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM plugin WHERE id = p_plugin AND NOT groups_bound) THEN NULL
    ELSE ARRAY(SELECT g.rudel_id FROM plugin_group g JOIN rudel r ON r.id = g.rudel_id
               WHERE g.plugin_id = p_plugin AND r.visibility <> 'private' AND r.archived_at IS NULL
               ORDER BY g.rudel_id) END
$$;

-- Unbeschränkt geht nur ohne ausgewählte Gruppe und ohne wirksames Recht, das eine Freigabe verlangt. Kommt eines dazu,
-- ist das Plugin beschränkt und bleibt es, bis ein Vereins-Admin es aufhebt.
CREATE FUNCTION cf_trg_plugin_groups_bound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.groups_bound := NEW.groups_bound OR EXISTS (SELECT 1 FROM plugin_group WHERE plugin_id = NEW.id) OR EXISTS (
    SELECT 1 FROM plugin_version v, unnest(NEW.scopes) s WHERE v.id = NEW.active_version AND s = ANY (@GROUP_SCOPES@)
      AND (v.manifest->'scopes' ? s OR v.manifest->'optional_scopes' ? s));
  RETURN NEW;
END
$$;
CREATE TRIGGER plugin_groups_bound BEFORE UPDATE OF groups_bound, scopes, active_version ON plugin
  FOR EACH ROW WHEN (NOT NEW.groups_bound) EXECUTE FUNCTION cf_trg_plugin_groups_bound();

CREATE FUNCTION cf_trg_plugin_group_chosen() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE plugin SET groups_bound = true WHERE id = NEW.plugin_id AND NOT groups_bound;
  RETURN NULL;
END
$$;
CREATE TRIGGER plugin_group_chosen AFTER INSERT ON plugin_group
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_group_chosen();

-- Kann das Plugin hier überhaupt Datensätze haben? Nie an Privatem. Mit `p_bound` (anlegen, ändern) dazu die Freigabe,
-- bei Terminen wie `cf_integration_audience_ok`; am Verein geht dann nichts, ohne freigegebene Gruppe auch an
-- Terminen des ganzen Vereins nicht. Personen prüft `cf_plugin_may`.
CREATE FUNCTION cf_plugin_owner_ok(p_plugin uuid, p_type text, p_id uuid, p_bound boolean) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE club boolean; targets jsonb; allowed uuid[];
BEGIN
  CASE p_type
    WHEN 'club' THEN RETURN p_id IS NULL AND NOT (p_bound AND cf_plugin_groups(p_plugin) IS NOT NULL);
    WHEN 'member' THEN RETURN EXISTS (SELECT 1 FROM member WHERE id = p_id AND anonymized_at IS NULL);
    WHEN 'rudel' THEN club := false; targets := jsonb_build_array(p_id);
    WHEN 'event' THEN
      SELECT aud_club, aud_rudel INTO club, targets FROM event WHERE id = p_id AND deleted_at IS NULL;
    ELSE
      SELECT o.aud_club, o.aud_rudel INTO club, targets FROM occurrence o JOIN event e ON e.id = o.event_id
      WHERE o.id = p_id AND e.deleted_at IS NULL;
  END CASE;
  IF p_bound THEN
    allowed := cf_plugin_groups(p_plugin);
  END IF;
  IF club THEN
    RETURN allowed IS NULL OR cardinality(allowed) > 0;
  END IF;
  RETURN EXISTS (SELECT 1 FROM rudel WHERE targets ? id::text AND visibility <> 'private'
                 AND (allowed IS NULL OR id = ANY (allowed)));
END
$$;

-- Rollen der handelnden Person im Plugin samt `club_admin`
CREATE FUNCTION cf_plugin_roles(p_plugin uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT cf_plugin_member_roles(p_plugin, cf_member()) $$;

-- Darf der Dienst an diesen Besitzer etwas hängen, ob Datensatz oder Karte (`/integration/ext/…`)? Bei einer Person
-- zählt ihre Mitgliedschaft in einer freigegebenen Gruppe.
CREATE FUNCTION cf_plugin_service_owner(p_plugin uuid, p_type text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_plugin_owner_ok(p_plugin, p_type, p_id, true)
    AND (p_type <> 'member' OR cf_plugin_groups(p_plugin) IS NULL OR EXISTS (
      SELECT 1 FROM rudel_membership WHERE member_id = p_id AND rudel_id = ANY (cf_plugin_groups(p_plugin))))
$$;

-- Handelt eine Plugin-Seite für jemanden, der ihr nicht gesagt hat, wer er ist? Dann darf keine Antwort verraten, was
-- von dieser Person stammt oder an ihr hängt: Der Dienst kann die Kennung zu einem Datensatz aus einem Formular haben
-- und erkannte sie daran wieder. Bausteine der App geben sich mit `app.plugin_view` zu erkennen (`records.app_tx`);
-- wer das vergisst, gilt als Seite.
CREATE FUNCTION cf_plugin_unnamed(p_plugin uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_plugin() IS NOT NULL AND cf_member() IS NOT NULL
    AND coalesce(current_setting('app.plugin_view', true), '') <> 'app'
    AND NOT cf_plugin_consent(p_plugin, cf_member(), 'identity', false)
$$;

CREATE FUNCTION cf_plugin_may(p_plugin uuid, p_collection text, p_right text, p_owner_type text, p_owner_id uuid,
                              p_author uuid) RETURNS boolean
-- COST: teuer je Zeile; eine Liste mit LIMIT soll dem Index folgen und früh aufhören
LANGUAGE plpgsql STABLE COST 10000 SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  me uuid := cf_member();
  c jsonb; rights jsonb; account uuid; admin boolean; target record; viewer boolean; editor boolean := false;
  -- Zeile für Zeile aufgerufen: Was die Sammlung nicht nennt, wird nicht nachgeschlagen
  by_role boolean := false;
  bound boolean := p_right IN ('write', 'create'); allowed uuid[];
  unnamed boolean := false;  -- Seite ohne Zustimmung: weder `author` noch „hängt an mir“ zählt; angelegt wird nur
                             -- an Verein, Gruppe und Termin
BEGIN
  SELECT v.manifest->'collections'->p_collection, p.account_id INTO c, account
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version WHERE p.id = p_plugin AND p.status = 'enabled';
  rights := c->CASE p_right WHEN 'read' THEN 'read' WHEN 'write' THEN 'write' WHEN 'create' THEN 'write'
                       WHEN 'delete' THEN 'write' END;
  IF rights IS NULL OR c->>'owner' IS DISTINCT FROM p_owner_type THEN
    RETURN false;
  END IF;
  IF cf_integration() IS NOT NULL THEN  -- der Dienst; ein Kontext mit beidem gilt nie als Person
    RETURN account = cf_integration() AND rights ? 'plugin' AND cf_integration_owner_ok(p_owner_type, p_owner_id)
      AND CASE WHEN bound THEN cf_plugin_service_owner(p_plugin, p_owner_type, p_owner_id)
               ELSE cf_plugin_owner_ok(p_plugin, p_owner_type, p_owner_id, false) END;
  END IF;
  SELECT is_club_admin INTO admin FROM member
  WHERE id = me AND status = 'active' AND app_blocked_at IS NULL AND app_deletion_at IS NULL;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF rights::text LIKE '%"role:%' THEN
    by_role := EXISTS (SELECT 1 FROM unnest(cf_plugin_member_roles(p_plugin, me)) r WHERE rights ? ('role:' || r));
  END IF;

  IF p_owner_id = me OR (p_right <> 'create' AND (p_author = me OR p_owner_id IS NULL)) THEN
    unnamed := cf_plugin_unnamed(p_plugin);
  END IF;
  IF p_owner_id IS NULL AND p_owner_type <> 'club' THEN
    IF unnamed AND p_right = 'read' THEN
      RETURN by_role OR rights ? 'editors' OR (rights ? 'viewers' AND p_owner_type <> 'member');
    END IF;
    RETURN by_role OR rights ?| ARRAY['author', 'viewers', 'editors'];
  END IF;

  IF NOT cf_plugin_owner_ok(p_plugin, p_owner_type, p_owner_id, bound) THEN
    RETURN false;
  END IF;
  IF p_right = 'delete' AND p_author IS NOT DISTINCT FROM me AND NOT unnamed THEN
    RETURN true;
  END IF;
  -- `viewer` wie die Zielgruppe von extension_record, `editor` wie events.can_edit_*
  CASE p_owner_type
    WHEN 'club' THEN
      viewer := true;
    WHEN 'member' THEN
      IF p_right = 'create' AND NOT EXISTS (SELECT 1 FROM member WHERE id = p_owner_id AND (listed OR id = me)) THEN
        RETURN false;
      END IF;
      IF bound THEN
        allowed := cf_plugin_groups(p_plugin);
        IF allowed IS NOT NULL AND NOT (by_role AND cardinality(allowed) > 0) AND NOT EXISTS (
          SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = ANY (allowed)) THEN
          RETURN false;
        END IF;
      END IF;
      viewer := p_owner_id = me AND NOT unnamed;
    WHEN 'rudel' THEN
      IF p_right = 'create' AND EXISTS (SELECT 1 FROM rudel WHERE id = p_owner_id AND archived_at IS NOT NULL) THEN
        RETURN false;
      END IF;
      viewer := EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = p_owner_id);
      editor := rights ? 'editors' AND (admin OR EXISTS (
        SELECT 1 FROM rudel_membership WHERE member_id = me AND rudel_id = p_owner_id AND role = 'admin'));
    ELSE
      IF p_owner_type = 'event' THEN
        SELECT e.id AS event_id, e.created_by, e.aud_club, e.aud_rudel, e.aud_members, e.aud_always INTO target
        FROM event e WHERE e.id = p_owner_id;
      ELSE
        SELECT e.id AS event_id, e.created_by, o.aud_club, o.aud_rudel, o.aud_members, o.aud_always INTO target
        FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = p_owner_id;
      END IF;
      viewer := target.aud_club OR target.aud_members ? me::text OR target.aud_always ? me::text
        OR EXISTS (SELECT 1 FROM rudel_membership WHERE member_id = me AND target.aud_rudel ? rudel_id::text);
      editor := rights ? 'editors' AND viewer AND (admin OR target.created_by IS NOT DISTINCT FROM me
        OR EXISTS (SELECT 1 FROM event_responsible WHERE event_id = target.event_id AND member_id = me)
        OR EXISTS (SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                   WHERE er.event_id = target.event_id AND rm.member_id = me AND rm.role = 'admin')
        OR (p_owner_type = 'occurrence' AND EXISTS (SELECT 1 FROM occurrence_responsible
                                                    WHERE occurrence_id = p_owner_id AND member_id = me)));
  END CASE;

  RETURN by_role OR editor OR (rights ? 'viewers' AND viewer)
    -- an einer anderen Person hängt niemand etwas an, nur weil die Sammlung `author` schreiben lässt
    OR (rights ? 'author' AND p_author IS NOT DISTINCT FROM me AND NOT unnamed
        AND (p_right = 'read' OR p_owner_type <> 'member' OR viewer) AND (p_right <> 'create' OR viewer));
END
$$;

-- Datensatz einer Sammlung mit `sync: true` anlegen (ohne p_version), ändern oder löschen (ohne p_data). Ergebnis:
-- 'ok', 'forbidden', 'exists' (die ID ist vergeben), 'not_found', 'version' (inzwischen geändert). Den Inhalt prüft
-- die API.
CREATE FUNCTION cf_ext_submit(p_plugin uuid, p_collection text, p_id uuid, p_owner_type text, p_owner_id uuid,
                              p_data jsonb, p_version integer, p_from_form boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE ns text; account uuid; x extension_record;
BEGIN
  SELECT p.slug, p.account_id INTO ns, account FROM plugin p JOIN plugin_version v ON v.id = p.active_version
  WHERE p.id = p_plugin AND p.status = 'enabled' AND v.manifest->'collections'->p_collection->>'sync' = 'true';
  IF NOT FOUND THEN
    RETURN 'forbidden';
  END IF;
  IF p_version IS NULL AND p_data IS NOT NULL THEN
    IF NOT cf_plugin_may(p_plugin, p_collection, 'create', p_owner_type, p_owner_id, cf_member()) THEN
      RETURN 'forbidden';
    END IF;
    INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, owner_id, author_id, data,
                                  from_form)
    VALUES (p_id, account, ns, p_collection, p_id::text, p_owner_type, p_owner_id, cf_member(), p_data, p_from_form)
    ON CONFLICT DO NOTHING;
    RETURN CASE WHEN FOUND THEN 'ok' ELSE 'exists' END;
  END IF;
  SELECT * INTO x FROM extension_record WHERE id = p_id AND namespace = ns AND type = p_collection
    AND key = p_id::text AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF NOT cf_plugin_may(p_plugin, p_collection, CASE WHEN p_data IS NULL THEN 'delete' ELSE 'write' END, x.owner_type,
                       x.owner_id, x.author_id) THEN
    RETURN 'forbidden';
  END IF;
  IF x.version <> coalesce(p_version, x.version) THEN
    RETURN 'version';
  END IF;
  UPDATE extension_record SET data = coalesce(p_data, '{}'), version = version + 1, updated_at = now(),
    from_form = from_form OR p_from_form, deleted_at = CASE WHEN p_data IS NULL THEN now() END WHERE id = p_id;
  RETURN 'ok';
END
$$;

-- Hat die Person diesen Datensatz verfasst und ist er gelöscht?
CREATE FUNCTION cf_ext_gone(p_plugin uuid, p_collection text, p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM extension_record x JOIN plugin p ON p.slug = x.namespace
                 WHERE p.id = p_plugin AND x.id = p_id AND x.type = p_collection AND x.author_id = cf_member()
                   AND x.deleted_at IS NOT NULL)
$$;

-- Leere, schon gelöschte Zeile für eine unbekannte ID; `integrations.housekeeping` räumt sie nach 30 Tagen ab. Nur wer
-- in die Sammlung schreiben dürfte, sonst könnte jede Person Zeilen anlegen.
CREATE FUNCTION cf_ext_forget(p_plugin uuid, p_collection text, p_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, author_id, data, deleted_at)
  SELECT p_id, p.account_id, p.slug, p_collection, p_id::text, 'club', cf_member(), '{}', now()
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version
  WHERE p.id = p_plugin AND v.manifest->'collections'->p_collection->>'sync' = 'true'
    AND cf_plugin_may(p_plugin, p_collection, 'write', v.manifest->'collections'->p_collection->>'owner', NULL,
                      cf_member())
  ON CONFLICT DO NOTHING
$$;

CREATE FUNCTION cf_trg_extension_record_own() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NEW.author_id IS NULL OR NEW.deleted_at IS NOT NULL THEN
    DELETE FROM extension_record_own WHERE id = NEW.id;
  ELSE
    INSERT INTO extension_record_own (id, member_id) VALUES (NEW.id, NEW.author_id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER extension_record_own AFTER INSERT OR UPDATE OF author_id, deleted_at ON extension_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_extension_record_own();

-- Datensatz ohne `sync` löschen. Über eine Policy ginge es nur bei dem, was man auch lesen darf; Eigenes geht immer.
CREATE FUNCTION cf_plugin_record_delete(p_plugin uuid, p_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  DELETE FROM plugin_record WHERE id = p_id AND plugin_id = p_plugin
    AND (cf_plugin() IS NULL OR plugin_id = cf_plugin())
    AND cf_plugin_may(plugin_id, collection, 'delete', owner_type, owner_id, author_id);
  RETURN FOUND;
END
$$;

-- Eigener Datensatz (als Person oder als Dienst des Plugins), auch ohne Leserecht, aber nie für eine Seite ohne
-- Zustimmung
CREATE FUNCTION cf_plugin_own_record(p_plugin uuid, p_id uuid)
RETURNS TABLE (collection text, owner_type text, owner_id uuid, author_id uuid, data jsonb, version integer,
               from_form boolean, created_at timestamptz, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT r.collection, r.owner_type, r.owner_id, r.author_id, r.data, r.version, r.from_form, r.created_at,
         r.updated_at
  FROM plugin p JOIN (
    SELECT plugin_id, NULL AS namespace, collection, owner_type, owner_id, author_id, data, version, from_form,
           created_at, updated_at FROM plugin_record WHERE id = p_id
    UNION ALL
    SELECT NULL, namespace, type, owner_type, owner_id, author_id, data, version, from_form, created_at,
           updated_at
    FROM extension_record WHERE id = p_id AND key = p_id::text AND deleted_at IS NULL
  ) r ON r.plugin_id = p.id OR r.namespace = p.slug
  WHERE p.id = p_plugin AND CASE WHEN cf_integration() IS NOT NULL
    THEN p.account_id = cf_integration() AND r.author_id IS NULL
    ELSE r.author_id = cf_member() AND NOT cf_plugin_unnamed(p.id) END
$$;

-- Besitzer, deren Datensätze die Person (oder der Dienst) alle lesen darf. Die Policy prüft Zeile für Zeile; eine Liste
-- in einer vollen Sammlung grenzt damit vorher ein.
CREATE FUNCTION cf_plugin_owners(p_plugin uuid, p_collection text) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  -- MATERIALIZED: sonst zieht der Planer die Prüfung unter das DISTINCT, also vor jede Zeile
  WITH o AS MATERIALIZED (SELECT DISTINCT r.owner_type, r.owner_id FROM plugin_record r
                          WHERE r.plugin_id = p_plugin AND r.collection = p_collection)
  SELECT o.owner_id FROM o WHERE cf_plugin_may(p_plugin, p_collection, 'read', o.owner_type, o.owner_id, NULL)
$$;

-- Legt die handelnde Person hier dienstlich an: über eine Rolle der Sammlung oder, bei `editors`, als Admin des Vereins
-- oder der Gruppe? Die Grenze je Person soll einzelne Mitglieder bremsen, nicht die Kasse. Wer einen Termin nur
-- angelegt hat oder für ihn verantwortlich ist, zählt wie alle.
CREATE FUNCTION cf_plugin_official(p_plugin uuid, p_collection text, p_owner_type text, p_owner_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (
    SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version,
      LATERAL (SELECT v.manifest->'collections'->p_collection->'write' AS w, cf_plugin_roles(p_plugin) AS roles) c
    WHERE p.id = p_plugin AND (
      EXISTS (SELECT 1 FROM unnest(c.roles) r WHERE c.w ? ('role:' || r))
      OR (c.w ? 'editors' AND ('club_admin' = ANY (c.roles) OR EXISTS (
        SELECT 1 FROM rudel_membership m WHERE m.member_id = cf_member() AND m.role = 'admin' AND CASE p_owner_type
          WHEN 'rudel' THEN m.rudel_id = p_owner_id
          WHEN 'event' THEN m.rudel_id IN (SELECT rudel_id FROM event_rudel WHERE event_id = p_owner_id)
          WHEN 'occurrence' THEN m.rudel_id IN (SELECT e.rudel_id FROM event_rudel e
                                                JOIN occurrence o ON o.event_id = e.event_id WHERE o.id = p_owner_id)
          ELSE false END)))))
$$;

-- Eine gemerkte ID (`cf_ext_forget`, schon gelöscht angelegt) ist nie dienstlich.
-- Wem die Bytes angerechnet werden: wer die Zeile angelegt oder zuletzt vergrößert hat (`bytes_by`). Über eine Seite
-- ohne Zustimmung allen zusammen (`bytes_pages`), dienstlich und beim Dienst niemandem.
CREATE FUNCTION cf_trg_plugin_official() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE pid uuid; coll text; grown boolean := true; duty boolean := false; page boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.official := OLD.official;
    NEW.unnamed := OLD.unnamed;
    NEW.from_form := NEW.from_form AND NOT OLD.unnamed;
    NEW.bytes_pages := OLD.bytes_pages;
    IF NEW.bytes_by IS NOT NULL THEN  -- leeren darf es die Anonymisierung
      NEW.bytes_by := OLD.bytes_by;
    END IF;
    IF TG_TABLE_NAME = 'plugin_record' THEN
      grown := NEW.bytes > OLD.bytes;
    ELSE
      grown := octet_length(NEW.data::text) > octet_length(OLD.data::text);
    END IF;
    IF NOT grown THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_TABLE_NAME = 'plugin_record' THEN
    pid := NEW.plugin_id;
    coll := NEW.collection;
  ELSE
    SELECT id INTO pid FROM plugin WHERE slug = NEW.namespace;
    coll := NEW.type;
  END IF;
  IF cf_member() IS NOT NULL AND pid IS NOT NULL THEN
    page := cf_plugin_unnamed(pid);
    duty := cf_plugin_official(pid, coll, NEW.owner_type, NEW.owner_id);
  END IF;
  NEW.bytes_pages := page;
  NEW.bytes_by := CASE WHEN pid IS NOT NULL AND NOT page AND NOT duty THEN cf_member() END;
  IF TG_OP = 'INSERT' THEN
    NEW.unnamed := NEW.author_id IS NOT NULL AND page;
    NEW.official := duty AND NEW.author_id IS NOT DISTINCT FROM cf_member();
    IF TG_TABLE_NAME = 'extension_record' THEN
      NEW.official := NEW.official AND NEW.deleted_at IS NULL;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER plugin_record_official
  BEFORE INSERT OR UPDATE OF official, unnamed, from_form, data, bytes, bytes_by, bytes_pages ON plugin_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_official();
CREATE TRIGGER extension_record_official
  BEFORE INSERT OR UPDATE OF official, unnamed, from_form, data, bytes_by, bytes_pages ON extension_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_official();

-- Verbrauch eines Plugins für die Grenzen, je Tabelle; `at_owner` nur bei `sync: true`. `by_person`: was die handelnde
-- Person in beiden Tabellen verfasst hat, gelöschte synchronisierte 30 Tage lang mit, ohne das, was sie dienstlich
-- oder über eine Seite ohne Zustimmung angelegt hat. `official`: Hier täte sie es dienstlich. `by_pages`:
-- was alle zusammen über Seiten ohne Zustimmung angelegt haben. Gelöschtes einer früheren Installation unter demselben
-- Namen zählt nie: Sie hatte ein anderes Dienstkonto. `person_bytes`, `pages_bytes`: angerechnete Bytes, ohne
-- den Datensatz `p_id`, um den es gerade geht; `row_bytes` ist dessen Größe.
CREATE FUNCTION cf_plugin_usage(p_plugin uuid, p_sync boolean, p_collection text, p_owner_type text, p_owner_id uuid,
                                p_id uuid, OUT records bigint, OUT bytes bigint,
                                OUT at_owner bigint, OUT by_person bigint,
                                OUT official boolean, OUT by_pages bigint, OUT pages_bytes bigint,
                                OUT person_bytes bigint, OUT row_bytes bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF p_sync THEN
    SELECT count(*), coalesce(sum(octet_length(x.data::text)), 0),
           count(*) FILTER (WHERE x.owner_type = p_owner_type AND x.owner_id IS NOT DISTINCT FROM p_owner_id
                                  AND x.deleted_at IS NULL),
           count(*) FILTER (WHERE x.unnamed),
           coalesce(sum(octet_length(x.data::text)) FILTER (WHERE x.bytes_pages AND x.id IS DISTINCT FROM p_id), 0),
           coalesce(sum(octet_length(x.data::text)) FILTER (WHERE x.bytes_by = cf_member()
                                                                  AND x.id IS DISTINCT FROM p_id), 0),
           coalesce(sum(octet_length(x.data::text)) FILTER (WHERE x.id = p_id), 0)
      INTO records, bytes, at_owner, by_pages, pages_bytes, person_bytes, row_bytes
    FROM extension_record x JOIN plugin p ON p.slug = x.namespace WHERE p.id = p_plugin
      AND (x.deleted_at IS NULL OR (x.author_id IS NOT NULL AND x.account_id = p.account_id
                                    AND x.deleted_at > now() - interval '30 days'));
  ELSE
    SELECT count(*), coalesce(sum(r.bytes), 0), 0, count(*) FILTER (WHERE r.unnamed),
           coalesce(sum(r.bytes) FILTER (WHERE r.bytes_pages AND r.id IS DISTINCT FROM p_id), 0),
           coalesce(sum(r.bytes) FILTER (WHERE r.bytes_by = cf_member() AND r.id IS DISTINCT FROM p_id), 0),
           coalesce(sum(r.bytes) FILTER (WHERE r.id = p_id), 0)
      INTO records, bytes, at_owner, by_pages, pages_bytes, person_bytes, row_bytes
    FROM plugin_record r WHERE r.plugin_id = p_plugin;
  END IF;
  by_person := (SELECT count(*) FROM plugin_record r
                WHERE r.plugin_id = p_plugin AND r.author_id = cf_member() AND NOT r.official
                  AND NOT r.unnamed)
    + (SELECT count(*) FROM extension_record x JOIN plugin p ON p.slug = x.namespace
       WHERE p.id = p_plugin AND x.author_id = cf_member() AND NOT x.official AND NOT x.unnamed
         AND (x.deleted_at IS NULL OR (x.account_id = p.account_id
                                       AND x.deleted_at > now() - interval '30 days')));
  official := cf_plugin_official(p_plugin, p_collection, p_owner_type, p_owner_id);
END
$$;

-- Welche dieser IDs sind Personen, und wie heißen sie für das Plugin? Nur wer der Kennung zugestimmt oder in
-- `p_senders` selbst ein Formular abgeschickt hat, bekommt eine; fehlende werden angelegt.
CREATE FUNCTION cf_plugin_subjects(p_plugin uuid, p_ids uuid[], p_senders uuid[])
RETURNS TABLE (member_id uuid, subject uuid, consented boolean)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m.id, CASE WHEN c.ok OR (m.id = ANY (p_senders) AND m.app_blocked_at IS NULL AND m.app_deletion_at IS NULL)
               THEN cf_plugin_subject(p_plugin, m.id, false) END, c.ok
  FROM member m CROSS JOIN LATERAL (SELECT cf_plugin_consent(p_plugin, m.id, 'identity', false) AS ok) c
  WHERE m.id = ANY (p_ids)
$$;

-- Kennt das Plugin diese Person? Seine Seite nur mit Zustimmung; der Dienst auch, wenn sie einen Knopf gedrückt oder
-- selbst ein Formular in eine Sammlung geschickt hat, die er liest.
CREATE FUNCTION cf_plugin_knows(p_plugin uuid, p_member uuid, p_service boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_plugin_consent(p_plugin, p_member, 'identity', false) OR (p_service
    AND EXISTS (SELECT 1 FROM member WHERE id = p_member AND app_blocked_at IS NULL AND app_deletion_at IS NULL) AND (
    EXISTS (SELECT 1 FROM plugin_subject WHERE plugin_id = p_plugin AND member_id = p_member AND acted_at IS NOT NULL)
    OR EXISTS (SELECT 1 FROM plugin_record r JOIN plugin p ON p.id = r.plugin_id
               JOIN plugin_version v ON v.id = p.active_version
               WHERE r.plugin_id = p_plugin AND r.author_id = p_member AND r.from_form
                 AND v.manifest->'collections'->r.collection->'read' ? 'plugin')))
$$;

CREATE FUNCTION cf_plugin_known_member(p_plugin uuid, p_subject uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT m FROM cf_plugin_member(p_plugin, p_subject) m
  WHERE m IS NOT NULL AND cf_plugin_knows(p_plugin, m, cf_integration() IS NOT NULL)
$$;

-- Knopf gedrückt: Schon mit dem Command kennt der Dienst die Person. Erst im Webhook gemerkt, überholte ein spätes
-- Ereignis ein `cf_plugin_forget_me`.
CREATE FUNCTION cf_plugin_acted(p_record uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  UPDATE plugin_subject s SET acted_at = now()
  FROM (SELECT cf_plugin_subject(p.id, cf_member(), false) AS subject
        FROM extension_record x JOIN plugin p ON p.slug = x.namespace WHERE x.id = p_record) k
  WHERE s.subject = k.subject
$$;

-- Bezug aus Formularen und Knöpfen beenden, nur für sich selbst und nie aus einer Plugin-Seite. Wahr, wenn es einen
-- gab.
CREATE FUNCTION cf_plugin_forget_me(p_plugin uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE pressed boolean;
BEGIN
  IF cf_member() IS NULL OR cf_plugin() IS NOT NULL THEN
    RETURN false;
  END IF;
  UPDATE plugin_subject SET acted_at = NULL
  WHERE plugin_id = p_plugin AND member_id = cf_member() AND acted_at IS NOT NULL;
  pressed := FOUND;
  UPDATE plugin_record SET from_form = false WHERE plugin_id = p_plugin AND author_id = cf_member() AND from_form;
  -- eine gelöschte Eingabe hinterlässt nur die Zustellung, die noch wartet
  RETURN pressed OR FOUND OR EXISTS (
    SELECT 1 FROM plugin p JOIN plugin_subject s ON s.plugin_id = p.id
    JOIN webhook_delivery d ON d.account_id = p.account_id
    WHERE p.id = p_plugin AND s.member_id = cf_member() AND d.status = 'pending' AND d.event_type LIKE 'Extension%'
      AND d.payload->'data'->>'person' = s.subject::text);
END
$$;

-- Wer die Kennung entzieht, ist auch nach einem früheren Knopfdruck unbekannt
CREATE FUNCTION cf_trg_plugin_consent_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE plugin_subject SET acted_at = NULL WHERE plugin_id = OLD.plugin_id AND member_id = OLD.member_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER plugin_consent_gone AFTER DELETE ON plugin_consent
  FOR EACH ROW WHEN (OLD.scope = 'identity') EXECUTE FUNCTION cf_trg_plugin_consent_gone();

CREATE FUNCTION cf_trg_extension_names_sender() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  NEW.names_sender := EXISTS (SELECT 1 FROM plugin p JOIN plugin_version v ON v.id = p.active_version
                              WHERE p.slug = NEW.namespace AND coalesce(v.manifest->>'identity', 'required') <> 'none');
  RETURN NEW;
END
$$;
CREATE TRIGGER extension_names_sender BEFORE INSERT OR UPDATE OF namespace, names_sender ON extension_record
  FOR EACH ROW EXECUTE FUNCTION cf_trg_extension_names_sender();

-- Eine neue Fassung kann die Identität ändern
CREATE FUNCTION cf_trg_plugin_names_sender() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  UPDATE extension_record x SET names_sender = v.manifest->>'identity' IS DISTINCT FROM 'none', updated_at = now()
  FROM plugin_version v
  WHERE v.id = NEW.active_version AND x.namespace = NEW.slug
    AND x.names_sender <> (v.manifest->>'identity' IS DISTINCT FROM 'none');
  RETURN NULL;
END
$$;
CREATE TRIGGER plugin_names_sender AFTER UPDATE OF active_version ON plugin
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_names_sender();

-- Sammlungen, die noch Datensätze auf den Geräten haben, nur für Vereins-Admins: Wechselt eine zu `sync: false`,
-- blieben sie dort liegen
CREATE FUNCTION cf_plugin_synced(p_plugin uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT coalesce(array_agg(DISTINCT x.type ORDER BY x.type), '{}') FROM extension_record x
  JOIN plugin p ON p.slug = x.namespace WHERE p.id = p_plugin AND x.deleted_at IS NULL AND cf_is_club_admin()
$$;

-- Personen, die andere auswählen dürfen (`member.listed`); der Dienst sieht `member` selbst nicht
CREATE FUNCTION cf_plugin_listed(p_ids uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id FROM member WHERE id = ANY (p_ids) AND listed AND coalesce(cf_member(), cf_integration()) IS NOT NULL $$;

CREATE FUNCTION cf_trg_plugin_record_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  DELETE FROM plugin_record WHERE owner_type = TG_TABLE_NAME AND owner_id = OLD.id;
  IF TG_TABLE_NAME = 'event' THEN
    DELETE FROM plugin_record WHERE owner_type = 'occurrence'
      AND owner_id IN (SELECT id FROM occurrence WHERE event_id = OLD.id);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER event_plugin_records AFTER UPDATE OF deleted_at ON event
  FOR EACH ROW WHEN (NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION cf_trg_plugin_record_owner();
CREATE TRIGGER event_plugin_records_gone AFTER DELETE ON event
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_record_owner();
CREATE TRIGGER occurrence_plugin_records AFTER DELETE ON occurrence
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_record_owner();
CREATE TRIGGER rudel_plugin_records AFTER DELETE ON rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_plugin_record_owner();
""".replace("@GROUP_SCOPES@", f"ARRAY{list(GROUP_SCOPES)}")

API = ["cf_plugin_groups(uuid)",
       "cf_plugin_roles(uuid)", "cf_plugin_may(uuid, text, text, text, uuid, uuid)",
       "cf_ext_submit(uuid, text, uuid, text, uuid, jsonb, integer, boolean)",
       "cf_plugin_own_record(uuid, uuid)", "cf_plugin_record_delete(uuid, uuid)",
       "cf_plugin_usage(uuid, boolean, text, text, uuid, uuid)",
       "cf_plugin_subjects(uuid, uuid[], uuid[])", "cf_plugin_listed(uuid[])",
       "cf_plugin_owners(uuid, text)", "cf_plugin_owner_ok(uuid, text, uuid, boolean)",
       "cf_plugin_service_owner(uuid, text, uuid)", "cf_plugin_unnamed(uuid)",
       "cf_ext_gone(uuid, text, uuid)", "cf_ext_forget(uuid, text, uuid)",
       "cf_plugin_known_member(uuid, uuid)", "cf_plugin_synced(uuid)",
       "cf_plugin_acted(uuid)", "cf_plugin_forget_me(uuid)"]
# nur für andere DEFINER-Funktionen und Trigger
INTERNAL = ["cf_plugin_knows(uuid, uuid, boolean)", "cf_plugin_official(uuid, text, text, uuid)",
            "cf_trg_plugin_record_owner()", "cf_trg_plugin_official()",
            "cf_trg_extension_record_own()", "cf_trg_plugin_consent_gone()",
            "cf_trg_extension_names_sender()", "cf_trg_plugin_names_sender()",
            "cf_trg_plugin_groups_bound()", "cf_trg_plugin_group_chosen()"]

# Ist ein Plugin gesetzt (`session.plugin_tx`), gilt nur dieses
OWN = "(cf_plugin() IS NULL OR plugin_id = cf_plugin())"
MAY = f"{OWN} AND cf_plugin_may(plugin_id, collection, '{{}}', owner_type, owner_id, author_id)"


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)
    for fn in [*API, *INTERNAL]:
        op.execute(f"REVOKE ALL ON FUNCTION {fn} FROM PUBLIC, cf_api, cf_worker")
    for fn in API:
        op.execute(f"GRANT EXECUTE ON FUNCTION {fn} TO cf_api")
    op.execute("""
ALTER TABLE extension_record_own ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON extension_record_own FROM cf_api;
CREATE POLICY extension_record_own_select ON extension_record_own FOR SELECT TO cf_api
  USING (member_id = (SELECT cf_member()));
""")
    if op.get_bind().exec_driver_sql("SELECT 1 FROM pg_publication WHERE pubname = 'powersync'").scalar():
        op.execute("ALTER PUBLICATION powersync ADD TABLE extension_record_own")
    op.execute(f"""
ALTER TABLE plugin_record ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON plugin_record FROM cf_powersync;
REVOKE UPDATE, DELETE ON plugin_record FROM cf_api;
GRANT UPDATE (data, version, bytes, from_form, updated_at) ON plugin_record TO cf_api;
CREATE POLICY plugin_record_select ON plugin_record FOR SELECT TO cf_api USING ({MAY.format("read")});
CREATE POLICY plugin_record_insert ON plugin_record FOR INSERT TO cf_api
  WITH CHECK (author_id IS NOT DISTINCT FROM cf_member() AND {MAY.format("create")});
CREATE POLICY plugin_record_update ON plugin_record FOR UPDATE TO cf_api
  USING ({MAY.format("write")}) WITH CHECK ({MAY.format("write")});
""")


def downgrade() -> None:
    op.execute("""DROP TRIGGER extension_record_own ON extension_record;
                  DROP TRIGGER extension_record_official ON extension_record;
                  DROP TRIGGER extension_names_sender ON extension_record; DROP TRIGGER plugin_names_sender ON plugin;
                  DROP TRIGGER plugin_consent_gone ON plugin_consent""")
    op.execute("""DROP TRIGGER plugin_groups_bound ON plugin; DROP TRIGGER plugin_group_chosen ON plugin_group;
                  ALTER TABLE plugin DROP COLUMN groups_bound;
                  DROP INDEX domain_event_consent; ALTER TABLE plugin_subject DROP COLUMN acted_at""")
    op.execute("DROP TABLE plugin_record, extension_record_own")
    op.execute("""DROP TRIGGER event_plugin_records ON event; DROP TRIGGER event_plugin_records_gone ON event;
                  DROP TRIGGER occurrence_plugin_records ON occurrence; DROP TRIGGER rudel_plugin_records ON rudel""")
    op.execute(f"DROP FUNCTION {', '.join([*API, *INTERNAL])}")
    op.execute("""ALTER TABLE extension_record DROP COLUMN author_id, DROP COLUMN version, DROP COLUMN from_form,
                  DROP COLUMN official, DROP COLUMN unnamed, DROP COLUMN bytes_by,
                  DROP COLUMN bytes_pages, DROP COLUMN names_sender""")
