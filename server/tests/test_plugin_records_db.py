"""Sammlungen der Plugins in der Datenbank (Migration 0054): Rechte aus dem Manifest, durchgesetzt von RLS und
nachgerechnet vom Referenzmodell, `cf_ext_submit`, Aufräumen mit dem Besitzer. Den Weg über REST prüft
test_plugin_records.py."""

import json
import re
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge.authz import Dataset, Visibility
from clubforge.ids import stable, uuid7
from clubforge.plugins import registry
from clubforge.plugins.scopes import SCOPES

from .test_integrations import one
from .test_plugins_registry import (  # noqa: F401
    ADA,
    EVERYONE,
    KASSE,
    MIA,
    OLE,
    PIA,
    SCHWIMMEN,
    TOM,
    _clean,
    ctx,
    insert,
    slug,
)

CASES = Path(__file__).parent / "plugin_records"
RIGHTS = json.loads((CASES / "rights.json").read_text(encoding="utf-8"))["cases"]
OWNER_CASES = json.loads((CASES / "owners.json").read_text(encoding="utf-8"))
SCHEMA = {"type": "object", "properties": {"text": {"type": "string"}, "wer": {"type": "string", "format": "uuid"}}}
OWNERS = ("club", "rudel", "event", "occurrence", "member")


def coll(owner_type: str, read: list[str], write: list[str], sync: bool = False) -> dict:
    return {"schema": SCHEMA, "owner": owner_type, "read": read, "write": write, "sync": sync}


def manifest(slug: str, collections: dict, **changes) -> dict:  # noqa: F811
    return {"manifest": 1, "id": slug, "version": "1.0.0", "min_clubforge": "0.1.0", "name": {"de": "Probe"},
            "description": {"de": "Probe"}, "publisher": {"name": "Beispielverein"},
            "roles": [{"id": "kasse", "label": {"de": "Kasse"}}],
            "service": {"mode": "external", "url": "https://example.org/dienst"}, "collections": collections, **changes}


def as_member(m: UUID, **more: str) -> dict:
    return {"app.member_id": str(m), **more}


INSERT = """INSERT INTO plugin_record (id, plugin_id, collection, owner_type, owner_id, author_id, data, bytes)
            VALUES (:i, :p, :c, :t, :o, :a, CAST(:d AS jsonb), 10)"""


def add(owner, pid: UUID, collection: str, owner_type: str, owner_id: UUID | None, author: UUID | None) -> UUID:
    rid = uuid7()
    with owner.begin() as c:
        c.execute(text(INSERT), {"i": rid, "p": pid, "c": collection, "t": owner_type, "o": owner_id, "a": author,
                                 "d": '{"text": "x"}'})
    return rid


def some_owners(owner) -> dict[str, list[UUID | None]]:
    """Je Art einige Besitzer, darunter private, abgesagte und solche mit eigenen Verantwortlichen"""
    with owner.connect() as c:
        def ids(sql: str) -> list[UUID]:
            return list(c.execute(text(sql)).scalars())

        events = ids("""(SELECT id FROM event WHERE visibility = 'club' ORDER BY id LIMIT 6)
                        UNION (SELECT id FROM event WHERE visibility = 'rudel' ORDER BY id LIMIT 25)
                        UNION (SELECT id FROM event WHERE visibility = 'private' ORDER BY id LIMIT 6)
                        UNION (SELECT event_id FROM event_responsible ORDER BY id LIMIT 10)""")
        occurrences = ids("""(SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                              WHERE e.visibility <> 'club' ORDER BY o.id LIMIT 30)
                             UNION (SELECT occurrence_id FROM occurrence_responsible ORDER BY id LIMIT 10)
                             UNION (SELECT occurrence_id FROM commitment WHERE member_id IN
                                    (SELECT id FROM member WHERE display_name <> '') ORDER BY id LIMIT 20)""")
        return {"club": [None], "rudel": ids("SELECT id FROM rudel ORDER BY id"), "event": events,
                "occurrence": occurrences, "member": [MIA, TOM, OLE, ADA]}


@pytest.fixture
def every(owner, slug):  # noqa: F811
    """Ein Plugin mit einer Sammlung je Besitzer und Recht und Datensätzen verschiedener Personen"""
    rights = {"author": ["author"], "viewers": ["viewers"], "editors": ["editors"], "kasse": ["role:kasse"],
              "admin": ["role:club_admin"], "dienst": ["plugin"]}
    kinds = {}
    for t in OWNERS:
        for name, r in rights.items():
            if len(kinds) < 20 and not (name == "editors" and t in ("club", "member")) and \
                    (t in ("event", "rudel") or name in ("author", "viewers", "editors", "kasse")):
                kinds[f"{t}-{name}"] = (t, r)
    assert {t for t, _ in kinds.values()} == set(OWNERS)
    pid, aid = insert(owner, manifest(slug, {k: coll(t, r, r) for k, (t, r) in kinds.items()}), [],
                      roles=(("kasse", None, TOM), ("weg", None, MIA)))
    owners = some_owners(owner)
    rows = []
    for k, (t, _) in kinds.items():
        for n, o in enumerate(owners[t]):
            rows.append({"i": uuid7(), "p": pid, "c": k, "t": t, "o": o, "a": (MIA, TOM, OLE, None)[n % 4], "d": "{}"})
    with owner.begin() as c:
        c.execute(text(INSERT), rows)
    return pid, aid, kinds, owners


def test_rls_und_referenzmodell_stimmen_ueberein(owner, ctx, every, sample_members):  # noqa: F811
    pid = every[0]
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
        total = c.execute(text("SELECT count(*) FROM plugin_record WHERE plugin_id = :p"), {"p": pid}).scalar()
    seen = {}
    for m in sample_members:
        c = ctx(as_member(m))
        got = set(c.execute(text("SELECT id FROM plugin_record WHERE plugin_id = :p"), {"p": pid}).scalars())
        want = {i for i in vis.visible(m)["plugin_record"] if vis.ds.rows["plugin_record"][i]["plugin_id"] == pid}
        assert got == want, (m, len(got - want), len(want - got))
        seen[m] = len(got)
    assert 0 < seen[MIA] < total and seen[TOM] != seen[MIA]  # die Probe unterscheidet Personen


def test_schreiben_und_anlegen_wie_im_referenzmodell(owner, ctx, every, sample_members):  # noqa: F811
    pid, _, kinds, owners = every
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
    cases = [(k, t, o, a) for k, (t, _) in kinds.items() for o in owners[t][:12] for a in ("me", OLE)]
    yes = 0
    for m in sample_members[:10]:
        c = ctx(as_member(m))
        for right in ("write", "create", "delete"):
            for k, t, o, a in cases:
                author = m if a == "me" else a
                got = c.execute(text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, :a)"),
                                {"p": pid, "c": k, "r": right, "t": t, "o": o, "a": author}).scalar()
                assert got is vis.plugin_may(m, pid, k, right, t, o, author), (m, right, k, o, a)
                yes += got
    assert yes > 100


def test_ohne_leserecht_sieht_man_nichts(owner, ctx, slug):  # noqa: F811
    pid, aid = insert(owner, manifest(slug, {"beleg": coll("member", ["role:kasse"], ["author"])}), [],
                      roles=(("kasse", None, TOM),))
    rid = add(owner, pid, "beleg", "member", MIA, MIA)
    q = text("SELECT id FROM plugin_record WHERE plugin_id = :p")
    for who, n in ((MIA, 0), (OLE, 0), (ADA, 0), (TOM, 1)):  # auch der Vereins-Admin nicht
        assert len(ctx(as_member(who)).execute(q, {"p": pid}).all()) == n, who
    assert ctx("keiner").execute(q, {"p": pid}).all() == []
    # der Dienst nur mit `plugin`, ein fremder nie
    assert ctx({"app.integration_id": str(aid)}).execute(q, {"p": pid}).all() == []
    # im Kontext eines anderen Plugins nicht einmal die Kasse
    assert ctx(as_member(TOM, **{"app.plugin_id": str(uuid7())})).execute(q, {"p": pid}).all() == []
    # eigene Zeile zum Wiedererkennen: nur die Verfasserin
    own = text("SELECT collection, author_id FROM cf_plugin_own_record(:p, :i)")
    assert ctx(as_member(MIA)).execute(own, {"p": pid, "i": rid}).all() == [("beleg", MIA)]
    for context in (as_member(OLE), as_member(TOM), {"app.integration_id": str(aid)}, "keiner"):
        assert ctx(context).execute(own, {"p": pid, "i": rid}).all() == []


def test_dienst_nur_mit_recht_und_nie_an_privatem(owner, ctx, slug):  # noqa: F811
    pid, aid = insert(owner, manifest(slug, {"notiz": coll("rudel", ["plugin"], ["plugin"])}), [])
    rid, hidden = add(owner, pid, "notiz", "rudel", SCHWIMMEN, None), add(owner, pid, "notiz", "rudel", KASSE, None)
    q = text("SELECT id FROM plugin_record WHERE id = ANY(:i)")
    ids = {"i": [rid, hidden]}
    assert ctx({"app.integration_id": str(aid)}).execute(q, ids).all() == [(rid,)]
    assert ctx({"app.integration_id": str(uuid7())}).execute(q, ids).all() == []
    # beide Kontexte zugleich gelten nie als Person
    assert ctx(as_member(ADA, **{"app.integration_id": str(uuid7())})).execute(q, ids).all() == []


def owner_plugin(owner, slug: str, rights: list[str], groups: tuple = (), roles: tuple = ()) -> UUID:  # noqa: F811
    """Je Besitzerart eine Sammlung zum Einreichen (`…-a`) und, wo es das gibt, eine für Bearbeitende (`…-e`)"""
    kinds = {f"{t}-{k}": coll(t, ["author"], [w, "role:kasse"])
             for t in OWNERS for k, w in (("a", "author"), ("e", "editors"))
             if k == "a" or t not in ("club", "member")}
    return insert(owner, manifest(slug, kinds, scopes=rights), rights, groups=groups, roles=roles)[0]


@pytest.mark.parametrize("rights", [["events:read"], ["events:read", "events:write"]], ids=["auswahl", "recht"])
def test_besitzer_wie_in_der_app(owner, slug, rights):  # noqa: F811
    """Gemeinsame Fälle mit dem Formular und der Tabelle der App. Mit einem Recht wie `events:write` ist ein Plugin
    immer beschränkt, sonst so, wie der Admin es festlegt."""
    pid = owner_plugin(owner, slug, rights)
    needs_groups = len(rights) > 1
    ids = {k: uuid7() for k in (*OWNER_CASES["groups"], *OWNER_CASES["events"])}
    with owner.connect() as c:  # wird zurückgerollt
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        for name, visibility in OWNER_CASES["groups"].items():
            c.execute(text("""INSERT INTO rudel (id, slug, name, visibility, archived_at)
                              VALUES (:i, :s, :s, :v, CASE WHEN :a THEN now() END)"""),
                      {"i": ids[name], "s": f"{slug}-{name}", "v": visibility, "a": name in OWNER_CASES["archived"]})
        for name, e in OWNER_CASES["events"].items():
            c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by)
                              VALUES (:i, :n, '2030-01-01 18:00', 60, :v, :m)"""),
                      {"i": ids[name], "n": name, "v": e["visibility"], "m": OLE})
            for g in e["groups"]:
                c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                          {"i": uuid7(), "e": ids[name], "r": ids[g]})
            c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at) VALUES
                              (:o, :e, '2030-01-01', '2030-01-01 17:00Z', '2030-01-01 18:00Z')"""),
                      {"o": stable("pytest-occurrence", ids[name]), "e": ids[name]})
        vis = Visibility(Dataset.load(c))
        base = set(vis.memberships[MIA])
        n = 0
        for case in OWNER_CASES["cases"]:
            bound = case["approved"] is not None
            if needs_groups and not bound:
                continue
            t, single = case["type"], case["type"] == "occurrence"
            thing = {"club": None, "member": MIA}.get(t, ids.get(case["owner"]))
            groups = {ids[g] for g in case["member_of"]}
            admin = {thing} if t == "rudel" and case["can_edit"] else set()
            creator = MIA if case["can_edit"] else OLE
            for table, column in (("plugin_group", "plugin_id"), ("plugin_role", "plugin_id")):
                c.execute(text(f"DELETE FROM {table} WHERE {column} = :p"), {"p": pid})
            c.execute(text("DELETE FROM rudel_membership WHERE rudel_id = ANY(:g)"), {"g": list(ids.values())})
            c.execute(text("UPDATE plugin SET groups_bound = :b WHERE id = :p"), {"b": bound, "p": pid})
            vis.ds.rows["plugin"][pid]["groups_bound"] = bound
            for g in case["approved"] or []:
                c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": pid, "g": ids[g]})
            for g in groups:
                c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :g, :m, :r)"),
                          {"i": uuid7(), "g": g, "m": MIA, "r": "admin" if g in admin else "member"})
            if case["write_by_role"]:
                c.execute(text("INSERT INTO plugin_role VALUES (:p, 'kasse', NULL, :m)"), {"p": pid, "m": MIA})
            if t in ("event", "occurrence"):
                c.execute(text("UPDATE event SET created_by = :m WHERE id = :e"), {"m": creator, "e": thing})
                vis.ds.rows["event"][thing]["created_by"] = creator
            vis.ds.plugin_groups = [{"plugin_id": pid, "rudel_id": ids[g]} for g in case["approved"] or []]
            vis.ds.plugin_roles = [{"plugin_id": pid, "role": "kasse", "club_role": None, "member_id": MIA}] \
                if case["write_by_role"] else []
            vis.memberships[MIA], vis.admin_of[MIA] = base | groups, admin
            o = stable("pytest-occurrence", thing) if single else thing
            name = f"{t}-{'e' if case['write_needs_edit'] else 'a'}"
            for right, want in (("create", case["create"]), ("read", case["read"]), ("delete", case["read"])):
                got = c.execute(text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, :a)"),
                                {"p": pid, "c": name, "r": right, "t": t, "o": o, "a": MIA}).scalar()
                assert got is want, (right, case)
                assert vis.plugin_may(MIA, pid, name, right, t, o, MIA) is want, ("Referenzmodell", right, case)
            n += 1
        assert n > 30
        for t in ("rudel", "event", "occurrence", "member"):
            assert c.execute(text("SELECT cf_plugin_owner_ok(:p, :t, :o, false)"),
                             {"p": pid, "t": t, "o": uuid7()}).scalar() is False


def test_nur_noch_private_gruppen_heisst_keine(owner, slug):  # noqa: F811
    pid = owner_plugin(owner, slug, ["events:read"])
    q = text("SELECT cf_plugin_groups(:p)")
    with owner.begin() as c:
        assert c.execute(q, {"p": pid}).scalar() is None
        c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": pid, "g": KASSE})
        assert c.execute(q, {"p": pid}).scalar() == []
    # eine archivierte zählt auch nicht: Dann schreibt an „ich selbst“ nicht einmal die Rolle, sonst schon
    with owner.connect() as c:  # wird zurückgerollt
        group = c.execute(text("""SELECT id FROM rudel r WHERE visibility <> 'private' AND archived_at IS NULL
                                  AND NOT EXISTS
                                  (SELECT 1 FROM rudel_membership WHERE rudel_id = r.id AND member_id = :m)
                                  ORDER BY id LIMIT 1"""), {"m": TOM}).scalar_one()
        c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": pid, "g": group})
        c.execute(text("INSERT INTO plugin_role VALUES (:p, 'kasse', NULL, :m)"), {"p": pid, "m": TOM})
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
        may = text("SELECT cf_plugin_may(:p, 'member-a', 'create', 'member', :m, :m)")
        for archived in (False, True):
            if archived:
                c.execute(text("UPDATE rudel SET archived_at = now() WHERE id = :g"), {"g": group})
            assert c.execute(q, {"p": pid}).scalar() == ([] if archived else [group])
            assert c.execute(may, {"p": pid, "m": TOM}).scalar() is not archived
            vis = Visibility(Dataset.load(c))
            assert vis.plugin_may(TOM, pid, "member-a", "create", "member", TOM, TOM) is not archived


def test_beschraenkung_faellt_nie_von_selbst(owner, slug):  # noqa: F811
    """Weder ein Update noch Zurückdrehen, ein entzogenes Recht oder eine gelöschte Gruppe heben sie auf."""
    q = text("SELECT cf_plugin_groups(:p)")

    def state(c):
        got = c.execute(q, {"p": pid}).scalar()
        vis = Visibility(Dataset.load(c)).plugin_groups(pid)
        assert (None if vis is None else sorted(vis)) == got
        return got

    def lift(c):
        c.execute(text("UPDATE plugin SET groups_bound = false WHERE id = :p"), {"p": pid})
        return state(c)

    pid = owner_plugin(owner, slug, ["events:read", "events:write"])
    with owner.connect() as c:  # wird zurückgerollt
        assert lift(c) == []  # solange das Recht wirkt, lässt sie sich nicht aufheben
        old, new = c.execute(text("SELECT active_version FROM plugin WHERE id = :p"), {"p": pid}).scalar(), uuid7()
        c.execute(text("""INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256)
                          SELECT :n, plugin_id, '1.1.0', manifest || '{"scopes": ["events:read"]}', 'y'
                          FROM plugin_version WHERE id = :o"""), {"n": new, "o": old})
        activate = text("UPDATE plugin SET active_version = :v WHERE id = :p")
        c.execute(activate, {"v": new, "p": pid})
        assert state(c) == []  # die neue Fassung verlangt das Recht nicht mehr
        assert lift(c) is None  # erst der Admin
        c.execute(activate, {"v": old, "p": pid})
        assert state(c) == []  # Recht wieder wirksam
        c.execute(activate, {"v": new, "p": pid})
        c.execute(text("UPDATE plugin SET scopes = '{events:read}' WHERE id = :p"), {"p": pid})
        assert state(c) == []
        assert lift(c) is None
        group = uuid7()
        c.execute(text("INSERT INTO rudel (id, slug, name, visibility) VALUES (:i, :s, :s, 'open')"),
                  {"i": group, "s": f"{slug}-g"})
        c.execute(text("INSERT INTO plugin_group VALUES (:p, :g)"), {"p": pid, "g": group})
        assert state(c) == [group] == lift(c)  # die Auswahl beschränkt von sich aus
        c.execute(text("DELETE FROM rudel WHERE id = :g"), {"g": group})
        assert state(c) == []


def test_neues_plugin_ist_beschraenkt(owner, ctx, slug):  # noqa: F811
    """Auch unter einem alten Namen neu installiert: Bis der Admin es aufhebt, legt es nirgends etwas an."""
    pid = owner_plugin(owner, slug, ["events:read"])
    assert registry.load(ctx("keiner"), slug).group_ids is None
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET slug = NULL, status = 'removing' WHERE id = :p"), {"p": pid})
        again, account = uuid7(), uuid7()
        c.execute(text("INSERT INTO service_account (id, name) VALUES (:a, :n)"), {"a": account, "n": f"{slug}-neu"})
        c.execute(text("INSERT INTO plugin (id, slug, account_id) VALUES (:i, :s, :a)"),
                  {"i": again, "s": slug, "a": account})
        c.execute(text("""INSERT INTO plugin_version (id, plugin_id, version, manifest, sha256)
                          SELECT :v, :i, version, manifest, 'z' FROM plugin_version WHERE plugin_id = :p"""),
                  {"v": uuid7(), "i": again, "p": pid})
        c.execute(text("""UPDATE plugin SET active_version = (SELECT id FROM plugin_version WHERE plugin_id = :i)
                          WHERE id = :i"""), {"i": again})
        c.execute(text(EVERYONE), {"p": again})
    assert registry.load(ctx("keiner"), slug).group_ids == frozenset()
    may = text("SELECT cf_plugin_may(:p, :c, 'create', :t, :o, cf_member())")
    club = one(owner, """SELECT id FROM event WHERE visibility = 'club' AND deleted_at IS NULL LIMIT 1""")[0]
    c = ctx(as_member(MIA))
    for t, o in (("club", None), ("event", club), ("rudel", SCHWIMMEN), ("member", MIA)):
        assert c.execute(may, {"p": again, "c": f"{t}-a", "t": t, "o": o}).scalar() is False, t


def test_noch_synchronisierte_sammlungen(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {"treff": coll("club", ["viewers"], ["author"], True)}), [])
    q = text("SELECT cf_plugin_synced(:p)")
    assert ctx(as_member(ADA)).execute(q, {"p": pid}).scalar() == []
    with owner.begin() as c:
        c.execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, data, deleted_at) VALUES
                          (:a, :s, 'treff', 'a', 'club', '{}', NULL), (:b, :s, 'treff', 'b', 'club', '{}', NULL),
                          (:c, :s, 'weg', 'c', 'club', '{}', now())"""),
                  {"a": uuid7(), "b": uuid7(), "c": uuid7(), "s": slug})
    assert ctx(as_member(ADA)).execute(q, {"p": pid}).scalar() == ["treff"]
    for who in (as_member(MIA), "keiner"):
        assert ctx(who).execute(q, {"p": pid}).scalar() == []


def test_freigabe_begrenzt_in_der_datenbank_nur_schreiben(owner, ctx, slug, sample_members):  # noqa: F811
    """Entzogene Freigabe: Vorhandenes bleibt lesbar und löschbar, ändern und anlegen lehnt schon die RLS ab"""
    m = one(owner, "SELECT member_id FROM rudel_membership WHERE rudel_id = :r ORDER BY 1 LIMIT 1", r=SCHWIMMEN)[0]
    other = one(owner, "SELECT id FROM rudel WHERE id <> :r AND visibility <> 'private' ORDER BY id LIMIT 1",
                r=SCHWIMMEN)[0]
    pid = owner_plugin(owner, slug, ["events:read"], groups=(other,), roles=(("kasse", None, TOM),))
    rid = add(owner, pid, "rudel-a", "rudel", SCHWIMMEN, m)
    row = {"i": uuid7(), "p": pid, "c": "rudel-a", "t": "rudel", "o": SCHWIMMEN, "a": m, "d": "{}"}
    c = ctx(as_member(m))
    assert c.execute(text("SELECT count(*) FROM plugin_record WHERE id = :i"), {"i": rid}).scalar() == 1
    assert c.execute(text("UPDATE plugin_record SET version = 2 WHERE id = :i"), {"i": rid}).rowcount == 0
    for who in (m, TOM):  # auch die Kasse nicht
        with pytest.raises(DBAPIError, match="row-level security"):
            ctx(as_member(who)).execute(text(INSERT), {**row, "a": who})
    with owner.connect() as o:
        vis = Visibility(Dataset.load(o))
    assert rid in vis.visible(m)["plugin_record"]
    kinds = ("club", "rudel", "event", "occurrence", "member")
    things = some_owners(owner)
    for who in sample_members[:6]:
        c = ctx(as_member(who))
        for right in ("create", "write", "delete", "read"):
            for t in kinds:
                for o in things[t][:15]:
                    got = c.execute(text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, :a)"),
                                    {"p": pid, "c": f"{t}-a", "r": right, "t": t, "o": o, "a": who}).scalar()
                    assert got is vis.plugin_may(who, pid, f"{t}-a", right, t, o, who), (who, right, t, o)
    with pytest.raises(DBAPIError, match="permission denied"):  # nur über die Funktion
        ctx(as_member(m)).execute(text("DELETE FROM plugin_record WHERE id = :i"), {"i": rid})
    gone = text("SELECT cf_plugin_record_delete(:p, :i)")
    assert ctx(as_member(OLE if m != OLE else MIA)).execute(gone, {"p": pid, "i": rid}).scalar() is False
    assert ctx(as_member(m, **{"app.plugin_id": str(uuid7())})).execute(gone, {"p": pid, "i": rid}).scalar() is False
    assert ctx(as_member(m)).execute(gone, {"p": pid, "i": rid}).scalar() is True


def test_rechte_mit_gruppen_sind_dieselben_wie_im_katalog(owner):
    src = one(owner, "SELECT prosrc FROM pg_proc WHERE proname = 'cf_trg_plugin_groups_bound'")[0]
    listed = set(re.findall(r"'([a-z]+:[a-z]+)'", src))
    assert listed == {k for k, s in SCOPES.items() if s.groups}


def test_schreiben_nur_im_eigenen_namen_und_ohne_umhaengen(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {"wunsch": coll("rudel", ["author"], ["author"])}), [])
    row = {"i": uuid7(), "p": pid, "c": "wunsch", "t": "rudel", "o": SCHWIMMEN, "a": MIA, "d": "{}"}
    member_of_it = one(owner, "SELECT member_id FROM rudel_membership WHERE rudel_id = :r LIMIT 1", r=SCHWIMMEN)[0]
    for who, change in ((member_of_it, {"a": ADA}), (member_of_it, {"a": None}), (PIA, {"a": PIA, "o": KASSE})):
        with pytest.raises(DBAPIError, match="row-level security"):
            ctx(as_member(who)).execute(text(INSERT), {**row, "a": who, **change})
    c = ctx(as_member(member_of_it))
    c.execute(text(INSERT), {**row, "a": member_of_it})
    for column in ("author_id", "owner_id", "plugin_id", "collection"):
        with pytest.raises(DBAPIError, match="permission denied"), c.begin_nested():
            c.execute(text(f"UPDATE plugin_record SET {column} = {column}"))
    assert c.execute(text("UPDATE plugin_record SET version = 2 WHERE id = :i"), row).rowcount == 1


@pytest.mark.parametrize("case", RIGHTS, ids=lambda c: "+".join(c["write"]))
def test_schreibrecht_ohne_besitzer(owner, ctx, slug, case):  # noqa: F811
    """Gemeinsame Fälle mit `collections[].write` in GET /plugins"""
    kinds = {t: coll(t, ["author"], case["write"]) for t in OWNERS if "editors" not in case["write"]
             or t not in ("club", "member")}
    pid, _ = insert(owner, manifest(slug, kinds), [], roles=(("kasse", None, TOM),))
    for t in kinds:
        if t == "club":
            continue  # der Verein ist ein bekannter Besitzer
        for who, m in (("member", MIA), ("kasse", TOM), ("club_admin", ADA)):
            got = ctx(as_member(m)).execute(text("SELECT cf_plugin_may(:p, :t, 'write', :t, NULL, cf_member())"),
                                            {"p": pid, "t": t}).scalar()
            assert got is case[who], (t, who)


@pytest.mark.parametrize("column", ["app_blocked_at", "app_deletion_at"])
def test_gesperrte_und_abgeschaltete(owner, ctx, slug, column):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {"frei": coll("club", ["viewers"], ["viewers"])}), [])
    rid = add(owner, pid, "frei", "club", None, OLE)
    q = text("SELECT count(*) FROM plugin_record WHERE id = :i")
    assert ctx(as_member(OLE)).execute(q, {"i": rid}).scalar() == 1
    with owner.begin() as c:
        c.execute(text(f"UPDATE member SET {column} = now() WHERE id = :m"), {"m": OLE})
    try:
        assert ctx(as_member(OLE)).execute(q, {"i": rid}).scalar() == 0
    finally:
        with owner.begin() as c:
            c.execute(text(f"UPDATE member SET {column} = NULL WHERE id = :m"), {"m": OLE})
    with owner.begin() as c:
        c.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    assert ctx(as_member(OLE)).execute(q, {"i": rid}).scalar() == 0


SUBMIT = "SELECT cf_ext_submit(:p, :c, :i, :t, :o, CAST(:d AS jsonb), :v, false)"


def test_ext_submit(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {"treff": coll("club", ["viewers"], ["author"], True),
                                           "leise": coll("club", ["author"], ["author"])}), [])
    rid = uuid7()
    base = {"p": pid, "c": "treff", "i": rid, "t": "club", "o": None, "d": '{"text": "a"}', "v": None}

    def submit(who: UUID, **change) -> str:
        c = ctx(as_member(who))
        out = c.execute(text(SUBMIT), {**base, **change}).scalar()
        c.commit()
        return out

    assert submit(MIA, c="leise") == "forbidden"  # Vertrauliches nie in extension_record
    assert submit(MIA, v=1) == "not_found"
    assert submit(MIA) == "ok" and submit(MIA) == "exists" and submit(OLE) == "exists"
    row = one(owner, "SELECT namespace, type, key, author_id, version, source_name FROM extension_record WHERE id = :i",
              i=rid)
    assert row[:5] == (slug, "treff", str(rid), MIA, 1) and row.source_name.startswith("Probe")
    # welche Datensätze die eigenen sind: Trigger, RLS und Referenzmodell; niemand trägt sich dort selbst ein
    with owner.connect() as c:
        vis = Visibility(Dataset.load(c))
    for who, want in ((MIA, {rid}), (OLE, set())):
        mine = set(ctx(as_member(who)).execute(text("SELECT id FROM extension_record_own")).scalars())
        assert mine == vis.visible(who)["extension_record_own"] == vis.synced(who)["extension_record_own"] and \
            mine & {rid} == want
    with pytest.raises(DBAPIError, match="permission denied"):
        ctx(as_member(OLE)).execute(text("UPDATE extension_record_own SET member_id = :m"), {"m": OLE})
    assert submit(OLE, v=1, d='{"text": "b"}') == "forbidden"
    assert submit(MIA, v=2, d='{"text": "b"}') == "version"
    assert submit(MIA, v=1, d='{"text": "b"}') == "ok"
    assert submit(MIA, d=None, v=1) == "version" and submit(MIA, d=None) == "ok" and submit(MIA, d=None) == "not_found"
    assert one(owner, "SELECT data, version, deleted_at IS NOT NULL FROM extension_record WHERE id = :i",
               i=rid)[:] == ({}, 3, True)
    # die Policies der Tabelle bleiben: direkt schreibt kein Mitglied
    with pytest.raises(DBAPIError, match="row-level security"):
        ctx(as_member(MIA)).execute(text("""INSERT INTO extension_record (id, namespace, type, key, owner_type, data)
                                            VALUES (:i, :n, 'treff', 'x', 'club', '{}')"""), {"i": uuid7(), "n": slug})


def consent(owner, pid: UUID, m: UUID) -> None:
    with owner.begin() as c:
        c.execute(text("""INSERT INTO plugin_consent (plugin_id, member_id, kind, scope, background)
                          VALUES (:p, :m, 'identity', 'identity', false)"""), {"p": pid, "m": m})


def test_kennungen_auf_einmal(owner, ctx, slug):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {}), [])
    stranger = uuid7()
    q = text("SELECT member_id, subject FROM cf_plugin_subjects(:p, :i, :s)")
    ids = {"p": pid, "i": [MIA, OLE, stranger]}
    assert dict(ctx(as_member(MIA)).execute(q, {**ids, "s": []}).all()) == {MIA: None, OLE: None}
    assert one(owner, "SELECT count(*) FROM plugin_subject WHERE plugin_id = :p", p=pid)[0] == 0
    consent(owner, pid, OLE)
    c = ctx(as_member(MIA))
    got = dict(c.execute(q, {**ids, "s": [MIA]}).all())
    assert set(got) == {MIA, OLE} and None not in got.values()
    assert c.execute(text("SELECT cf_plugin_member(:p, :s)"), {"p": pid, "s": got[OLE]}).scalar() == OLE
    c.commit()
    with owner.begin() as o:
        o.execute(text("UPDATE plugin SET status = 'disabled' WHERE id = :p"), {"p": pid})
    assert dict(ctx(as_member(MIA)).execute(q, {"p": pid, "i": [MIA, stranger], "s": [MIA]}).all()) == {MIA: None}


def test_datensaetze_gehen_mit_besitzer_und_plugin(owner, slug):  # noqa: F811
    pid, _ = insert(owner, manifest(slug, {"e": coll("event", ["viewers"], ["author"]),
                                           "o": coll("occurrence", ["viewers"], ["author"]),
                                           "r": coll("rudel", ["viewers"], ["author"])}), [])
    occ = one(owner, """SELECT id, event_id FROM occurrence o WHERE NOT EXISTS (SELECT 1 FROM commitment c
                        WHERE c.occurrence_id = o.id) ORDER BY id LIMIT 1""")
    count = "SELECT count(*) FROM plugin_record WHERE plugin_id = :p"
    for sql, n in (("UPDATE event SET deleted_at = now() WHERE id = :e", 1),
                   ("DELETE FROM occurrence_stats WHERE id = :o; DELETE FROM occurrence WHERE id = :o", 2),
                   ("DELETE FROM plugin WHERE id = :p", 0)):
        with owner.connect() as c:  # wird zurückgerollt
            for k, t, o in (("e", "event", occ.event_id), ("o", "occurrence", occ.id), ("r", "rudel", SCHWIMMEN)):
                c.execute(text(INSERT), {"i": uuid7(), "p": pid, "c": k, "t": t, "o": o, "a": MIA, "d": "{}"})
            for part in sql.split(";"):
                c.execute(text(part), {"e": occ.event_id, "o": occ.id, "p": pid})
            assert c.execute(text(count), {"p": pid}).scalar() == n, sql
