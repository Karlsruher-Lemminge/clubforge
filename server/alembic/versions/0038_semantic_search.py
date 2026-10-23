"""Semantische Suche (F-SRCH-02, SPEC-v2 § 6, A9): Vektoren für Termine, Nachrichten, Neuigkeiten und Mitfahrten.

- `*_vector`: ein Vektor je Zeile (pgvector, 384 Dimensionen wie multilingual-e5-small), mit Fremdschlüssel und
  ON DELETE CASCADE, damit hart gelöschte Zeilen (abgelaufene Nachrichten) ihren Vektor mitnehmen. Nicht im Sync und
  nicht in der Publikation; die API liest sie nie direkt (RLS ohne Policy), nur über `cf_semantic_candidates`.
- `embedding_queue`: Trigger (SECURITY DEFINER, die schreibende Rolle braucht kein Recht darauf) merken neue und
  geänderte Zeilen vor; der Worker (`embeddings.py`, BYPASSRLS) rechnet sie aus und leert die Schlange. Eine erneute
  Änderung setzt `queued_at` neu: Daran erkennt der Worker, dass er gerade einen veralteten Text gerechnet hat.
- `cf_semantic_candidates(kind, q, n)`: die nächsten Vektoren ohne Rücksicht auf Rechte. Die API verbindet das Ergebnis
  mit der jeweiligen Tabelle unter RLS; erst diese Verbindung entscheidet, was die Person sieht (wie die übrige Suche).
  Nur cf_api darf sie aufrufen.

Revision ID: 0038
"""

from alembic import op

revision = "0038"
down_revision = "0037"

DIM = 384
KINDS = {"message": "message", "event": "event", "news": "news_post", "ride": "ride"}
# Texte, die eine Neuberechnung auslösen (Trigger), je Tabelle
WATCH = {"message": "body, deleted_at, expires_at, system_type, moderation_state",
         "event": "title, description, location, deleted_at",
         "news_post": "title, body",
         "ride": "meeting_point, note, status"}


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS vector")
    for kind, table in KINDS.items():
        op.execute(f"""
CREATE TABLE {kind}_vector (
  id uuid PRIMARY KEY REFERENCES {table}(id) ON DELETE CASCADE,
  vec vector({DIM}) NOT NULL,
  model text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX {kind}_vector_hnsw ON {kind}_vector USING hnsw (vec vector_cosine_ops);
ALTER TABLE {kind}_vector ENABLE ROW LEVEL SECURITY;""")
    op.execute("""
CREATE TABLE embedding_queue (
  kind text NOT NULL CHECK (kind IN ('message', 'event', 'news', 'ride')),
  id uuid NOT NULL,
  queued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, id)
);
CREATE INDEX embedding_queue_queued_at ON embedding_queue (queued_at);
ALTER TABLE embedding_queue ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION cf_queue_embedding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
BEGIN
  INSERT INTO embedding_queue (kind, id) VALUES (TG_ARGV[0], NEW.id)
  ON CONFLICT (kind, id) DO UPDATE SET queued_at = now();
  RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION cf_queue_embedding() FROM PUBLIC, cf_api, cf_worker;

-- Kandidaten nach Kosinus-Abstand, ohne Rechteprüfung: der Aufrufer (API) verbindet unter RLS mit der Tabelle.
-- ef_search über dem höchsten n, sonst liefert der HNSW-Index weniger als n Zeilen.
CREATE FUNCTION cf_semantic_candidates(kind text, q vector, n integer) RETURNS TABLE (id uuid, distance real)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public SET hnsw.ef_search = 400 AS
$$
BEGIN
  IF kind NOT IN ('message', 'event', 'news', 'ride') THEN
    RAISE EXCEPTION 'unbekannte Art %', kind;
  END IF;
  RETURN QUERY EXECUTE format('SELECT v.id, (v.vec <=> $1)::real FROM %I v ORDER BY v.vec <=> $1 LIMIT $2',
                              kind || '_vector') USING q, least(n, 400);
END
$$;
REVOKE EXECUTE ON FUNCTION cf_semantic_candidates(text, vector, integer) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_semantic_candidates(text, vector, integer) TO cf_api;""")
    for kind, table in KINDS.items():
        op.execute(f"""
CREATE TRIGGER {table}_embedding AFTER INSERT OR UPDATE OF {WATCH[table]} ON {table}
  FOR EACH ROW EXECUTE FUNCTION cf_queue_embedding('{kind}')""")


def downgrade() -> None:
    for kind, table in KINDS.items():
        op.execute(f"DROP TRIGGER {table}_embedding ON {table}")
        op.execute(f"DROP TABLE {kind}_vector")
    op.execute("DROP FUNCTION cf_semantic_candidates(text, vector, integer)")
    op.execute("DROP FUNCTION cf_queue_embedding()")
    op.execute("DROP TABLE embedding_queue")
