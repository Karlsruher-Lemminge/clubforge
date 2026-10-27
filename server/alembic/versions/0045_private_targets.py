"""Ziel-Rudel ohne private IDs: `event.rudel_ids` und `news_post.rudel_ids` nennen nur noch nicht private Rudel.

Beide Anzeige-Kopien liegen in Buckets, die auch Personen außerhalb privater Ziel-Rudel bekommen (Verein, andere
Rudel, Verantwortliche); bisher standen dort die IDs privater Rudel (nicht deren Namen). Private Ziele kommen jetzt nur
über die Verknüpfungen `event_rudel` und `news_post_rudel` aufs Gerät, im Bucket des Rudels selbst (Stream
`rudel_mine`); die App vereint beides (`eventTargets`/`newsTargets` in core). Verknüpfungen einer Neuigkeit erst mit
dem Veröffentlichen (`news_post_rudel.published`, Entwürfe kennt nur die verfassende Person; sie lädt die Ziele beim
Bearbeiten über REST).

- Rechte und Zielgruppe (`aud_rudel`) hängen weiter an allen Zielen, nur die Anzeige-Kopie ist gefiltert.
- Ändert ein Rudel seine Sichtbarkeit, ziehen Events und Neuigkeiten mit diesem Ziel nach.

Revision ID: 0045
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0045"
down_revision = "0044"

FUNCTIONS = """
ALTER TABLE news_post_rudel ADD COLUMN published boolean NOT NULL DEFAULT false;

-- nicht private Rudel aus einer Liste von IDs (Anzeige-Kopie)
CREATE FUNCTION cf_public_rudel_ids(ids jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT cf_json_ids(ARRAY(SELECT r.id::text FROM jsonb_array_elements_text(ids) x JOIN rudel r ON r.id = x::uuid
                           WHERE r.visibility <> 'private'))
$$;
REVOKE ALL ON FUNCTION cf_public_rudel_ids(jsonb) FROM PUBLIC, cf_api, cf_worker;

-- Stand 0019; rudel_ids ohne private Rudel
CREATE OR REPLACE FUNCTION cf_refresh_event_row(e uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  a record; always jsonb; resp_all jsonb; shown jsonb;
BEGIN
  SELECT * INTO a FROM cf_event_audience(e);
  IF NOT FOUND THEN RETURN; END IF;
  -- Event-Zeile ohne Fenster: alle mit Zusage oder Verantwortung für irgendeinen Termin (F-EVT-07 AK3, F-EVT-08)
  always := CASE WHEN a.live THEN cf_json_ids(
                 ARRAY(SELECT c.member_id::text FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                       WHERE o.event_id = e)
                 || ARRAY(SELECT r.member_id::text FROM occurrence_responsible r
                          JOIN occurrence o ON o.id = r.occurrence_id WHERE o.event_id = e)
                 -- Review Mitfahrten (0019)
                 || ARRAY(SELECT r.driver_id::text FROM ride r JOIN occurrence o ON o.id = r.occurrence_id
                          WHERE o.event_id = e)
                 || ARRAY(SELECT p.member_id::text FROM ride_passenger p JOIN ride r ON r.id = p.ride_id
                          JOIN occurrence o ON o.id = r.occurrence_id WHERE o.event_id = e)) ELSE '[]' END;
  resp_all := cf_json_ids(ARRAY(SELECT member_id::text FROM event_responsible WHERE event_id = e));
  shown := cf_public_rudel_ids(a.rudel);
  UPDATE event SET aud_club = a.club, aud_rudel = a.rudel, aud_members = a.members, aud_always = always,
                   responsible_ids = resp_all, rudel_ids = shown
  WHERE id = e AND (aud_club, aud_rudel, aud_members, aud_always, responsible_ids, rudel_ids)
                   IS DISTINCT FROM (a.club, a.rudel, a.members, always, resp_all, shown);
END
$$;

-- Stand 0016; rudel_ids ohne private Rudel, Verknüpfungen erst veröffentlicht auf die Geräte
CREATE OR REPLACE FUNCTION cf_refresh_news_row(n uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE
  p record; ids jsonb; shown jsonb; club boolean; rud jsonb; author jsonb;
BEGIN
  SELECT id, audience, published, author_id INTO p FROM news_post WHERE id = n;
  IF NOT FOUND THEN RETURN; END IF;
  ids := CASE WHEN p.audience = 'rudel'
              THEN cf_json_ids(ARRAY(SELECT rudel_id::text FROM news_post_rudel WHERE news_post_id = n)) ELSE '[]' END;
  shown := cf_public_rudel_ids(ids);
  club := p.published AND p.audience = 'club';
  rud := CASE WHEN p.published THEN ids ELSE '[]' END;
  author := CASE WHEN p.published THEN jsonb_build_array(p.author_id::text) ELSE '[]' END;
  UPDATE news_post SET rudel_ids = shown, aud_club = club, aud_rudel = rud
  WHERE id = n AND (rudel_ids, aud_club, aud_rudel) IS DISTINCT FROM (shown, club, rud);
  UPDATE news_post_rudel SET published = p.published WHERE news_post_id = n AND published IS DISTINCT FROM p.published;
  UPDATE news_reaction SET aud_club = club, aud_rudel = rud, aud_members = author
  WHERE news_post_id = n AND (aud_club, aud_rudel, aud_members) IS DISTINCT FROM (club, rud, author);
  UPDATE conversation SET aud_club = club, aud_rudel = rud, aud_members = author
  WHERE news_post_id = n AND kind = 'news'
    AND (aud_club, aud_rudel, aud_members) IS DISTINCT FROM (club, rud, author);
END
$$;

CREATE FUNCTION cf_trg_rudel_targets() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  PERFORM cf_refresh_event_row(event_id) FROM event_rudel WHERE rudel_id = NEW.id;
  PERFORM cf_refresh_news_row(news_post_id) FROM news_post_rudel WHERE rudel_id = NEW.id;
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION cf_trg_rudel_targets() FROM PUBLIC, cf_api, cf_worker;

CREATE TRIGGER rudel_targets AFTER UPDATE OF visibility ON rudel
  FOR EACH ROW WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility) EXECUTE FUNCTION cf_trg_rudel_targets();

-- nur Änderungen der Verknüpfung selbst, nicht des Merkers `published` (den schreibt cf_refresh_news_row)
DROP TRIGGER news_post_rudel_audience ON news_post_rudel;
CREATE TRIGGER news_post_rudel_audience AFTER INSERT OR UPDATE OF news_post_id, rudel_id OR DELETE ON news_post_rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_post_rudel();

SELECT cf_refresh_event_row(id) FROM event;
SELECT cf_refresh_news_row(id) FROM news_post;
"""


def _functions_of(filename: str, names: tuple[str, ...], attr: str = "FUNCTIONS") -> str:
    """Funktionsstände aus einer älteren Migration, um sie beim Downgrade wiederherzustellen."""
    spec = importlib.util.spec_from_file_location(filename, Path(__file__).parent / filename)
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = []
    for stmt in getattr(mod, attr).split("\nCREATE "):
        body = stmt.removeprefix("OR REPLACE ").removeprefix("CREATE ")
        if any(body.startswith(f"FUNCTION {n}(") for n in names):
            out.append("CREATE OR REPLACE " + body.split("\n-- ")[0])
    if len(out) != len(names):
        raise RuntimeError(f"Funktionen {names} nicht vollständig in {filename} gefunden")
    return "\n".join(out)


def upgrade() -> None:
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("""
DROP TRIGGER rudel_targets ON rudel;
DROP FUNCTION cf_trg_rudel_targets();
DROP TRIGGER news_post_rudel_audience ON news_post_rudel;
CREATE TRIGGER news_post_rudel_audience AFTER INSERT OR UPDATE OR DELETE ON news_post_rudel
  FOR EACH ROW EXECUTE FUNCTION cf_trg_news_post_rudel();
""")
    op.execute(_functions_of("0019_rides_review.py", ("cf_refresh_event_row",)))
    op.execute(_functions_of("0016_news.py", ("cf_refresh_news_row",)))
    op.execute("ALTER FUNCTION cf_refresh_event_row(uuid) SET search_path = public, pg_temp")
    op.execute("ALTER FUNCTION cf_refresh_news_row(uuid) SET search_path = public, pg_temp")
    op.execute("DROP FUNCTION cf_public_rudel_ids(jsonb)")
    op.execute("ALTER TABLE news_post_rudel DROP COLUMN published")
    op.execute("SELECT cf_refresh_event_row(id) FROM event")
    op.execute("SELECT cf_refresh_news_row(id) FROM news_post")
