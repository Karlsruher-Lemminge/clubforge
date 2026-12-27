"""Geteilte Adressen: Vereins-Admins legen fest, wer eine Adresse benutzt.

Steht eine Adresse bei mehreren aktiven Mitgliedern (Familienadresse), kam damit niemand hinein. `email_owner` nennt die
eine Person, die sie benutzt. Die Festlegung gilt nur, solange diese Person aktiv ist und die Adresse in der Quelle hat;
sonst gelten die bisherigen Regeln. Anmeldung (`cf_match_identity`) und Link per Mail (`cf_email_login_member`) werten
sie gleich aus.

Revision ID: 0089
"""

import importlib.util
from pathlib import Path

from alembic import op

revision = "0089"
down_revision = "0088"

_spec = importlib.util.spec_from_file_location("m0087", Path(__file__).with_name("0087_member_source_service.py"))
_m0087 = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_m0087)

CONFIRM = "cf_mail_key(email_normalized) = cf_mail_key(p_email)"
# Zeilen anderer Personen zählen nicht, wenn die Adresse jemandem gehört
OWNED = _m0087.MATCH + """
    AND NOT EXISTS (SELECT 1 FROM email_owner w JOIN member wm ON wm.id = w.member_id AND wm.status = 'active'
                    JOIN member_email we ON we.member_id = w.member_id AND we.email_normalized = w.email_normalized
                    WHERE w.email_normalized = e.email_normalized AND w.member_id <> e.member_id)"""


def upgrade() -> None:
    op.execute("""
CREATE TABLE email_owner (
  email_normalized text PRIMARY KEY CHECK (length(email_normalized) <= 320),
  member_id uuid NOT NULL REFERENCES member(id) ON DELETE CASCADE,
  set_by uuid REFERENCES member(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON email_owner (member_id);
REVOKE ALL ON email_owner FROM PUBLIC, cf_api, cf_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON email_owner TO cf_api;
GRANT SELECT, DELETE ON email_owner TO cf_worker;
ALTER TABLE email_owner ENABLE ROW LEVEL SECURITY;
CREATE POLICY email_owner_admin ON email_owner FOR ALL TO cf_api
  USING (cf_is_club_admin()) WITH CHECK (cf_is_club_admin());
""")
    op.execute(_m0087.LOGIN.format(match=OWNED, confirm=CONFIRM))


def downgrade() -> None:
    op.execute(_m0087.LOGIN.format(match=_m0087.MATCH, confirm=CONFIRM))
    op.execute("DROP TABLE email_owner")
