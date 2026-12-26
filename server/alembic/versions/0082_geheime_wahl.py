"""Geheime Wahl (F-POLL): eine Stimme je Person, endgültig, und nirgends steht, wer was gewählt hat.

Eine anonyme Umfrage verbirgt die Stimmen vor anderen, in `poll_vote` stehen sie aber mit Person. Bei `poll.secret`
gibt es keine solche Zeile:

- `poll_ballot`: wer abgestimmt hat. Ohne Zeitpunkt und ohne Wahl; auf die Geräte geht nur die eigene Zeile.
- `poll_tally`: Summe je Option. Einzelne Zettel gibt es nicht: Reihenfolge, Zeitpunkt oder ID verbänden sie wieder mit
  der Person. Keine Rolle außer dem Eigentümer liest die Tabelle, auch nicht während der Wahl.
- `cf_poll_cast` schreibt beides in einem Schritt, mit gesperrter Umfrage.

Die Zahlen gehen erst nach dem Ende an andere (`after_close`) und nur ab drei Stimmen: Bei einer oder zwei wüsste man,
wer was gewählt hat. Wer den Server betreibt und die Datenbank während der Wahl beobachtet, kann Stimmen zuordnen; davor
schützt keine Zeile in dieser Migration (docs/betrieb/datenschutz.md).
"""

from alembic import op

revision = "0082"
down_revision = "0081"
branch_labels = None
depends_on = None

SCHEMA = """
ALTER TABLE poll ADD COLUMN secret boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT poll_secret_check CHECK (NOT secret OR (kind = 'choice' AND anonymous AND NOT multi
    AND NOT allow_add_options AND results_visibility = 'after_close'));

CREATE TABLE poll_ballot (
  id uuid PRIMARY KEY,
  poll_id uuid NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES member(id),
  UNIQUE (poll_id, member_id)
);
CREATE INDEX ON poll_ballot (member_id);
CREATE TABLE poll_tally (
  option_id uuid PRIMARY KEY REFERENCES poll_option(id) ON DELETE CASCADE,
  poll_id uuid NOT NULL REFERENCES poll(id) ON DELETE CASCADE,
  votes integer NOT NULL DEFAULT 0
);
CREATE INDEX ON poll_tally (poll_id);

ALTER TABLE poll_ballot ENABLE ROW LEVEL SECURITY;
ALTER TABLE poll_tally ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON poll_tally FROM cf_api, cf_worker, cf_powersync;
REVOKE INSERT, UPDATE, DELETE ON poll_ballot FROM cf_api;
CREATE POLICY poll_ballot_select ON poll_ballot FOR SELECT TO cf_api USING (member_id = cf_member());
ALTER PUBLICATION powersync ADD TABLE poll_ballot;
"""

FUNCTIONS = """
-- 'ok', 'again' (hat schon abgestimmt), 'closed' oder 'invalid'. Ob die Person die Umfrage sieht, prüft auch die
-- Funktion: Sie umgeht die RLS. Die ID ist die von `polls.ballot_id`.
CREATE FUNCTION cf_poll_cast(p_id uuid, p_poll uuid, p_option uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE p poll;
BEGIN
  SELECT * INTO p FROM poll WHERE id = p_poll AND secret AND conversation_id IN (SELECT cf_my_conversation_ids())
    AND (participant_ids = '[]' OR participant_ids ? cf_member()::text) FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM poll_option WHERE id = p_option AND poll_id = p.id) THEN
    RETURN 'invalid';
  END IF;
  IF p.closed_at IS NOT NULL OR p.deadline <= now() THEN
    RETURN 'closed';
  END IF;
  IF EXISTS (SELECT 1 FROM poll_ballot WHERE poll_id = p.id AND member_id = cf_member()) THEN
    RETURN 'again';
  END IF;
  INSERT INTO poll_ballot (id, poll_id, member_id) VALUES (p_id, p.id, cf_member());
  INSERT INTO poll_tally (option_id, poll_id, votes) VALUES (p_option, p.id, 1)
    ON CONFLICT (option_id) DO UPDATE SET votes = poll_tally.votes + 1;
  RETURN 'ok';
END
$$;
REVOKE ALL ON FUNCTION cf_poll_cast(uuid, uuid, uuid) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_poll_cast(uuid, uuid, uuid) TO cf_api;

-- wie in 0015; geheime Wahlen zählen aus `poll_tally`, erst nach dem Ende und erst ab drei Stimmen
CREATE OR REPLACE FUNCTION cf_poll_recount(p uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO poll_result (id, counts, voters, conversation_id)
  SELECT p,
         CASE WHEN NOT q.secret THEN
           coalesce((SELECT jsonb_object_agg(option_id, jsonb_build_object('yes', y, 'maybe', mb, 'no', n))
                     FROM (SELECT option_id, count(*) FILTER (WHERE answer = 'yes') AS y,
                                  count(*) FILTER (WHERE answer = 'maybe') AS mb,
                                  count(*) FILTER (WHERE answer = 'no') AS n
                           FROM poll_vote WHERE poll_id = p GROUP BY option_id) x), '{}')
         WHEN q.closed_at IS NOT NULL AND t.n >= 3 THEN
           (SELECT jsonb_object_agg(option_id, jsonb_build_object('yes', votes, 'maybe', 0, 'no', 0))
            FROM poll_tally WHERE poll_id = p)
         ELSE '{}' END,
         CASE WHEN NOT q.secret THEN (SELECT count(DISTINCT member_id) FROM poll_vote WHERE poll_id = p)
              WHEN q.closed_at IS NOT NULL THEN t.n ELSE 0 END,
         q.conversation_id
  FROM poll q, (SELECT coalesce(sum(votes), 0)::integer AS n FROM poll_tally WHERE poll_id = p) t
  WHERE q.id = p
  ON CONFLICT (id) DO UPDATE SET counts = excluded.counts, voters = excluded.voters, updated_at = now()
  WHERE (poll_result.counts, poll_result.voters) IS DISTINCT FROM (excluded.counts, excluded.voters)
$$;
"""

RECOUNT_0015 = """
CREATE OR REPLACE FUNCTION cf_poll_recount(p uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  INSERT INTO poll_result (id, counts, voters, conversation_id)
  SELECT p,
         coalesce((SELECT jsonb_object_agg(option_id, jsonb_build_object('yes', y, 'maybe', mb, 'no', n))
                   FROM (SELECT option_id, count(*) FILTER (WHERE answer = 'yes') AS y,
                                count(*) FILTER (WHERE answer = 'maybe') AS mb,
                                count(*) FILTER (WHERE answer = 'no') AS n
                         FROM poll_vote WHERE poll_id = p GROUP BY option_id) x), '{}'),
         (SELECT count(DISTINCT member_id) FROM poll_vote WHERE poll_id = p),
         conversation_id
  FROM poll WHERE id = p
  ON CONFLICT (id) DO UPDATE SET counts = excluded.counts, voters = excluded.voters, updated_at = now()
  WHERE (poll_result.counts, poll_result.voters) IS DISTINCT FROM (excluded.counts, excluded.voters)
$$;
"""


def upgrade() -> None:
    op.execute(SCHEMA)
    op.execute(FUNCTIONS)


def downgrade() -> None:
    op.execute("DROP FUNCTION cf_poll_cast(uuid, uuid, uuid)")
    op.execute(RECOUNT_0015)
    # Offene Wahlen endeten sonst als gewöhnliche Umfrage, in der alle noch einmal abstimmen könnten
    op.execute("UPDATE poll SET closed_at = now() WHERE secret AND closed_at IS NULL")
    op.execute("DROP TABLE poll_tally, poll_ballot")
    op.execute("ALTER TABLE poll DROP COLUMN secret")
