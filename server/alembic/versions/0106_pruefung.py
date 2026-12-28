"""Nachbesserungen aus der Sicherheitsprüfung zu 0.8.17.

- `cf_link_external`: Ein Vereins-Admin bestätigt, dass ein Datensatz der Quelle und eine Person dieselbe sind.
- Live-Standort: Wer sein App-Konto gelöscht hat, ist sofort nicht mehr zu sehen, nicht erst nach dem Aufräumen.
- Website-Kalender und Bildschirme: Termine archivierter Gruppen bleiben weg.
- Zu zweit (Direktnachricht, Fahrt) blendet eine Meldung nichts aus: Der Zustand verriete, wer gemeldet hat.
- `cf_powersync` verliert Leserechte auf Tabellen, die kein Stream nutzt.

Revision ID: 0106
"""

from alembic import op

revision = "0106"
down_revision = "0105"

READER = """
CREATE OR REPLACE FUNCTION cf_live_reader(p_conversation uuid, p_member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  SELECT EXISTS (SELECT 1 FROM conversation c JOIN member m ON m.id = p_member
                 WHERE c.id = p_conversation AND c.kind IN ('event', 'ride', 'dm')
                   AND m.status = 'active' AND m.app_blocked_at IS NULL %s
                   AND m.id IN (SELECT cf_conversation_readers(c.id)))
$$;"""
OCCURRENCES = """
CREATE OR REPLACE FUNCTION cf_public_occurrences(p_rudel uuid[], p_club boolean, p_days integer, p_location boolean,
  p_limit integer) RETURNS TABLE(id uuid, title text, start_at timestamptz, end_at timestamptz, all_day boolean,
  tzid text, location text, meeting jsonb, cancelled boolean, groups jsonb, departments jsonb)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS
$$
  SELECT o.id, coalesce(o.title_override, e.title), o.start_at, o.end_at, e.all_day, e.tzid,
         CASE WHEN p_location THEN coalesce(o.location_override, e.location) END,
         CASE WHEN p_location THEN coalesce(o.meeting_override, e.meeting) END,
         o.cancelled_at IS NOT NULL,
         (SELECT coalesce(jsonb_agg(r.name ORDER BY r.name), '[]')
          FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
          WHERE NOT o.aud_club AND r.id = ANY (p_rudel) AND r.visibility <> 'private' {live}),
         (SELECT coalesce(jsonb_agg(DISTINCT d.name), '[]')
          FROM jsonb_array_elements_text(o.aud_rudel) a(id) JOIN rudel r ON r.id = a.id::uuid
          JOIN department d ON d.id = r.department_id
          WHERE NOT o.aud_club AND r.id = ANY (p_rudel) AND r.visibility <> 'private' {live})
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE e.deleted_at IS NULL AND o.end_at > now()
    AND o.start_at < (date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') + make_interval(days => p_days))
                     AT TIME ZONE 'Europe/Berlin'
    AND ((p_club AND o.aud_club) OR EXISTS (SELECT 1 FROM unnest(p_rudel) g(id) JOIN rudel r ON r.id = g.id
                               WHERE o.aud_rudel ? g.id::text {live}
                                 AND cf_integration_audience_ok(false, o.aud_rudel, g.id)))
  ORDER BY o.start_at, 2 LIMIT p_limit
$$;"""

# Stand 0061; {pair} schließt Unterhaltungen zu zweit aus, dort käme nur eine Person als Meldende infrage
REPORTED = """
CREATE OR REPLACE FUNCTION cf_image_reported(a uuid, t text, o uuid, since timestamptz) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$
  WITH hit AS (
    SELECT r.reporter_id, r.status, r.created_at, r.decided_at, r.decidable FROM report r
    WHERE (r.target_type = 'attachment' AND r.target_id = a)
       OR (r.target_type = t AND t IN ('message', 'news_post') AND r.target_id = o)
       OR (r.target_type = 'member_profile' AND t = 'member' AND r.target_id = o)),
  dismissed AS (SELECT reporter_id, decided_at FROM hit WHERE status = 'dismissed' AND decided_at >= since),
  pending AS (SELECT reporter_id, created_at FROM hit h WHERE status IN ('open', 'escalated') AND decidable
                AND NOT EXISTS (SELECT 1 FROM dismissed d WHERE d.reporter_id = h.reporter_id))
  SELECT {pair}EXISTS (SELECT 1 FROM pending p
                 WHERE NOT EXISTS (SELECT 1 FROM dismissed d WHERE d.decided_at <= p.created_at))
      OR (SELECT count(DISTINCT reporter_id) >= 3 FROM pending){end}
$$;"""
PAIR = """NOT (t = 'message' AND EXISTS (SELECT 1 FROM message m JOIN conversation c ON c.id = m.conversation_id
                 WHERE m.id = o AND c.kind IN ('dm', 'ride') AND jsonb_array_length(m.participant_ids) <= 2)) AND ("""
# Stand 0063; {changed}: `updated_at` geht an alle Beteiligten und verriete die Meldung auch ohne `held`
REPORT_IMAGES = """
CREATE OR REPLACE FUNCTION cf_trg_report_images() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
DECLARE r report;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  UPDATE attachment a SET review_state = x.state, updated_at = now()
  FROM (SELECT i.id, CASE WHEN cf_image_reported(i.id, i.owner_type, i.owner_id, i.created_at)
                           THEN 'reported' ELSE 'ok' END AS state
        FROM attachment i
        WHERE i.kind IN ('image', 'video') AND i.review_state <> 'pending'
          AND CASE r.target_type
                WHEN 'attachment' THEN i.id = r.target_id
                WHEN 'member_profile' THEN i.owner_type = 'member' AND i.owner_id = r.target_id
                ELSE i.owner_type = r.target_type AND i.owner_id = r.target_id END) x
  WHERE a.id = x.id AND a.review_state <> x.state;
  IF r.target_type = 'message' THEN  -- `held` rechnet message_link_preview_held aus
    -- Sperre: Trägt der Worker gerade die Karte ein, sieht sonst keine der beiden Transaktionen die andere
    PERFORM 1 FROM message WHERE id = r.target_id FOR UPDATE;
    UPDATE message SET link_preview = link_preview, updated_at = now()
    WHERE id = r.target_id AND link_preview->>'title' IS NOT NULL{changed};
  END IF;
  RETURN NULL;
END
$$;"""
CHANGED = """
      AND (link_preview->>'held' IS NOT NULL)
          <> cf_image_reported(id, 'message', id, coalesce(edited_at, created_at))"""
RECOUNT = """
UPDATE attachment SET review_state = 'ok', updated_at = now()
WHERE owner_type = 'message' AND review_state = 'reported'
  AND NOT cf_image_reported(id, owner_type, owner_id, created_at);
UPDATE message SET link_preview = link_preview, updated_at = now()
WHERE link_preview->>'held' IS NOT NULL AND link_preview->>'title' IS NOT NULL;"""

# Nie im Sync; die Standardrechte gaben cf_powersync trotzdem Lesezugriff
UNSYNCED = """live_location, read_receipt, read_receipt_start, service_account, service_token, webhook_subscription,
  webhook_delivery, session, command_log, notification_delivery, push_subscription, member_email, email_owner,
  member_source, sync_run, sync_conflict, gcal_config, ical_token, export_job, deletion_request, problem_report,
  message_edit, message_vector, audit_log, domain_event, file, event_source"""


def upgrade() -> None:
    op.execute(f"REVOKE SELECT ON {UNSYNCED} FROM cf_powersync")
    op.execute(READER % "AND m.app_deletion_at IS NULL")
    op.execute(OCCURRENCES.replace("{live}", "AND r.archived_at IS NULL"))
    op.execute(REPORTED.replace("{pair}", PAIR).replace("{end}", ")"))
    op.execute(REPORT_IMAGES.replace("{changed}", CHANGED))
    op.execute(RECOUNT)
    op.execute("""
CREATE FUNCTION cf_link_external(p_member uuid, p_external text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS
$$
BEGIN
  IF NOT cf_is_club_admin() OR EXISTS (SELECT 1 FROM member WHERE external_id = p_external) THEN
    RETURN false;
  END IF;
  UPDATE member SET external_id = p_external, updated_at = now() WHERE id = p_member AND external_id IS NULL;
  RETURN FOUND;
END
$$;
REVOKE ALL ON FUNCTION cf_link_external(uuid, text) FROM PUBLIC, cf_api, cf_worker;
GRANT EXECUTE ON FUNCTION cf_link_external(uuid, text) TO cf_api;
""")


def downgrade() -> None:
    op.execute(f"GRANT SELECT ON {UNSYNCED} TO cf_powersync")
    op.execute("DROP FUNCTION cf_link_external(uuid, text)")
    op.execute(OCCURRENCES.replace("{live}", ""))
    op.execute(READER % "")
    op.execute(REPORTED.replace("{pair}", "").replace("{end}", ""))
    op.execute(REPORT_IMAGES.replace("{changed}", ""))
