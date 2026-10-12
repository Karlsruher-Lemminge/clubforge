"""Prüft die JUnit-Datei des pytest-Laufs: Der Contract-Test muss gelaufen sein (nicht übersprungen,
nicht abgewählt). Ein stilles Überspringen würde die Rechte-Prüfung (SPEC-v2 § 5.3) aushebeln."""

import sys
import xml.etree.ElementTree as ET

ERWARTET = {
    "test_rls_matches_authz",
    "test_rls_without_context_sees_nothing",
    "test_powersync_matches_authz",
    "test_search_respects_visibility",
    "test_personas_sanity",
}

root = ET.parse(sys.argv[1]).getroot()
gelaufen = set()
for case in root.iter("testcase"):
    if case.get("classname", "").endswith("test_contract"):
        if any(child.tag in ("skipped", "failure", "error") for child in case):
            sys.exit(f"Contract-Test {case.get('name')} nicht bestanden oder übersprungen")
        gelaufen.add(case.get("name"))

fehlt = ERWARTET - gelaufen
if fehlt:
    sys.exit(f"Contract-Tests nicht gelaufen: {sorted(fehlt)}")
print(f"Contract-Test: {len(gelaufen)} Tests gelaufen")
