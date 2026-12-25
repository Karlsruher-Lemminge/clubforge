"""Grenzen in Sammlungen: `limits` im Manifest, z. B. zehn Plätze je Schicht oder ein Boot nur einmal je Zeit

`cf_plugin_limit` zählt über alle Datensätze einer Sammlung, auch über die, die die handelnde Person nicht lesen darf,
und nennt nur die verletzte Regel. Eine Abfrage statt eines Index: Eine neue Fassung mit einer strengeren Regel lässt
sich so auch über Daten installieren, die sie schon verletzen. Verbindlich ist sie durch den Lock, den jeder Schreibweg
für Datensätze nimmt (`records._lock`); hier noch einmal, damit kein Aufruf ohne ihn auskommt. Löschen braucht keinen,
es gibt nur Plätze frei.

Nur neue Funktionen: Ein älterer Server läuft damit weiter.

Revision ID: 0067
Revises: 0062
"""

from alembic import op

revision = "0067"
down_revision = "0062"
branch_labels = None
depends_on = None

FUNCTIONS = """
-- Zeitpunkt aus einem Feld mit `format` `date` oder `date-time`; NULL für alles andere, was aus einer früheren Fassung
-- des Schemas stammen kann
CREATE FUNCTION cf_plugin_time(p_value jsonb) RETURNS timestamptz
LANGUAGE sql STABLE SET search_path = public, pg_temp AS
$$
  SELECT CASE WHEN jsonb_typeof(p_value) = 'string' AND pg_input_is_valid(p_value #>> '{}', 'timestamptz')
              THEN (p_value #>> '{}')::timestamptz END
$$;

-- Erste Regel aus `limits`, die dieser Datensatz verletzen würde, sonst NULL. `p_old`: bisheriger Inhalt beim Ändern;
-- bleiben die Felder einer Regel gleich, gilt sie nicht noch einmal.
CREATE FUNCTION cf_plugin_limit(p_plugin uuid, p_collection text, p_id uuid, p_owner_id uuid, p_author uuid,
                                p_data jsonb, p_old jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  c jsonb; ns text; synced boolean; rule jsonb; fields text[]; same jsonb; exact text[]; places numeric; taken bigint;
  lo timestamptz; hi timestamptz; days boolean; f_from text; f_to text;
BEGIN
  SELECT v.manifest->'collections'->p_collection, p.slug INTO c, ns
  FROM plugin p JOIN plugin_version v ON v.id = p.active_version WHERE p.id = p_plugin;
  IF jsonb_typeof(c->'limits') IS DISTINCT FROM 'array' THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('extension_record'), hashtext(ns));
  synced := coalesce((c->>'sync')::boolean, false);

  FOR rule IN SELECT value FROM jsonb_array_elements(c->'limits') WITH ORDINALITY ORDER BY ordinality LOOP
    -- was der Dienst anlegt, hat niemand verfasst
    CONTINUE WHEN rule->>'author' = 'true' AND p_author IS NULL;
    f_from := rule->'overlap'->>'from';
    f_to := rule->'overlap'->>'to';
    fields := ARRAY(SELECT jsonb_array_elements_text(coalesce(rule->'by', '[]')));
    CONTINUE WHEN p_old IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM unnest(array_remove(fields || f_from || f_to, NULL)) f WHERE p_old->f IS DISTINCT FROM p_data->f);

    places := CASE
      WHEN jsonb_typeof(rule->'max') = 'number' THEN (rule->>'max')::numeric
      WHEN rule->'max' ? 'setting' THEN coalesce(
        (SELECT (s.value #>> '{}')::numeric FROM plugin_setting s WHERE s.plugin_id = p_plugin
           AND s.key = rule->'max'->>'setting' AND jsonb_typeof(s.value) = 'number'),
        (rule->'max'->>'default')::numeric)
      ELSE (SELECT (x.v #>> '{}')::numeric FROM (
              SELECT r.data->(rule->'max'->>'field') AS v FROM plugin_record r
              WHERE r.plugin_id = p_plugin AND r.collection = rule->'max'->>'collection'
                AND r.id::text = lower(p_data->>(rule->'max'->>'id'))
              UNION ALL
              SELECT r.data->(rule->'max'->>'field') FROM extension_record r
              WHERE r.namespace = ns AND r.type = rule->'max'->>'collection' AND r.key = r.id::text
                AND r.deleted_at IS NULL AND r.id::text = lower(p_data->>(rule->'max'->>'id'))) x
            WHERE jsonb_typeof(x.v) = 'number')
      END;
    places := floor(coalesce(places, 0));

    -- Derselbe Zeitpunkt lässt sich mit verschiedenen Zeitzonen schreiben, dieselbe UUID groß und klein: Diese Felder
    -- vergleicht erst die Abfrage. Für alle anderen genügt `@>`, auch 1 und 1.0 sind dort gleich
    exact := ARRAY(SELECT f FROM unnest(fields) f
                   WHERE c->'schema'->'properties'->f->>'format' IN ('date-time', 'uuid'));
    same := coalesce((SELECT jsonb_object_agg(f, p_data->f) FROM unnest(fields) f WHERE f <> ALL (exact)), '{}');
    days := c->'schema'->'properties'->f_from->>'format' = 'date';
    lo := cf_plugin_time(p_data->f_from);
    hi := cf_plugin_time(p_data->f_to) + CASE WHEN days THEN interval '1 day' ELSE interval '0' END;

    WITH kept AS (
      SELECT r.data FROM plugin_record r
      WHERE NOT synced AND r.plugin_id = p_plugin AND r.collection = p_collection AND r.id <> p_id
        AND (rule->>'within' = 'collection' OR r.owner_id IS NOT DISTINCT FROM p_owner_id)
        AND (rule->>'author' IS DISTINCT FROM 'true' OR r.author_id = p_author)
      UNION ALL
      SELECT r.data FROM extension_record r
      WHERE synced AND r.namespace = ns AND r.type = p_collection AND r.key = r.id::text AND r.deleted_at IS NULL
        AND r.id <> p_id
        AND (rule->>'within' = 'collection' OR r.owner_id IS NOT DISTINCT FROM p_owner_id)
        AND (rule->>'author' IS DISTINCT FROM 'true' OR r.author_id = p_author)
    ), hit AS (
      SELECT cf_plugin_time(k.data->f_from) AS s,
             cf_plugin_time(k.data->f_to) + CASE WHEN days THEN interval '1 day' ELSE interval '0' END AS e
      FROM kept k WHERE k.data @> same AND NOT EXISTS (
        SELECT 1 FROM unnest(exact) f WHERE lower(k.data->>f) IS DISTINCT FROM lower(p_data->>f)
          AND (c->'schema'->'properties'->f->>'format' = 'uuid'
               OR cf_plugin_time(k.data->f) IS DISTINCT FROM cf_plugin_time(p_data->f)))
    ), edge AS (
      SELECT s AS t, 1 AS d FROM hit WHERE s < e AND s < hi AND e > lo
      UNION ALL SELECT e, -1 FROM hit WHERE s < e AND s < hi AND e > lo
    )
    -- mit `overlap` die höchste Belegung zur selben Zeit: Zwei Buchungen nacheinander belegen nur einen Platz
    SELECT CASE WHEN f_from IS NULL THEN (SELECT count(*) FROM hit)
                ELSE (SELECT coalesce(max(n), 0) FROM (SELECT sum(d) OVER (ORDER BY t, d) AS n FROM edge) x) END
      INTO taken;
    IF taken >= places THEN
      RETURN rule->>'id';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
"""

LIMIT = "cf_plugin_limit(uuid, text, uuid, uuid, uuid, jsonb, jsonb)"


def upgrade() -> None:
    op.execute(FUNCTIONS)
    op.execute(f"REVOKE ALL ON FUNCTION {LIMIT}, cf_plugin_time(jsonb) FROM PUBLIC, cf_api, cf_worker")
    op.execute(f"GRANT EXECUTE ON FUNCTION {LIMIT} TO cf_api")


def downgrade() -> None:
    op.execute(f"DROP FUNCTION {LIMIT}, cf_plugin_time(jsonb)")
