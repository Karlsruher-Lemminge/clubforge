// Ruft die Gegenseite (scripts/app-test-control.py) mit PFAD auf; die Antwort steht in output.antwort
var r = http.get(STEUERUNG + PFAD);
if (!r.ok) throw new Error(PFAD + ': ' + r.body);
output.antwort = json(r.body);
