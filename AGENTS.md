# AGENTS.md – Regeln für Mitwirkende und Coding-Agenten

Gilt für Freiwillige genauso wie für KI-Agenten. Überblick und Schnellstart: [README.md](README.md).
Die Spezifikation liegt unter [docs/spec/](docs/spec/); Verweise wie „SPEC-v2 § 2.5" in Kommentaren beziehen
sich darauf. Wenn Code und Spezifikation sich widersprechen, nachfragen statt raten.

## Entwicklung nur mit Docker

- Es braucht keine lokale Python- oder Node-Installation. Server, Tests, Migrationen und der Web-Export
  laufen in Containern. Ein `Dockerfile` in der Repo-Wurzel baut das eine Image (Server, Web-Export, Betriebsdateien);
  Compose baut es ohne weitere Angaben als `clubforge:dev`, im Produktivbetrieb kommt es aus der Registry (`CLUBFORGE_IMAGE`/`CLUBFORGE_VERSION`).
- Ausnahme: native iOS-/Android-Builds (`expo prebuild`, Simulator, Gerät) und die Desktop-App (Rust/Tauri,
  `apps/desktop`). `apps/mobile/ios/`, `apps/mobile/android/`, `apps/mobile/dist-desktop/` und `src-tauri/target/`
  entstehen dabei und werden nicht eingecheckt.
- Keine Geheimnisse einchecken. `deploy/.env` wird von `deploy/gen-env.sh` erzeugt und steht in `.gitignore`.
- Testdaten sind fiktiv (`example.org`). Keine echten Personen- oder Vereinsdaten in Code, Tests, Seeds oder Doku.

## Checks ausführen

Alle Befehle im Repo-Wurzelverzeichnis, mit laufendem Stack (`docker compose -f deploy/compose.yaml up -d --build`):

```bash
# Server-Tests (pytest) inkl. Contract-Test, RLS, Sync, Suche, Commands
docker compose -f deploy/compose.yaml --profile tools run --rm tests
# einzelne Datei oder Test
docker compose -f deploy/compose.yaml --profile tools run --rm tests pytest -q tests/test_contract.py
# Testverein neu anlegen (nur in leere Datenbank)
docker compose -f deploy/compose.yaml --profile tools run --rm seed
# kleiner, rein fiktiver Radsport-Verein „Radtreff Beispiel“ (80 Mitglieder) statt des Standard-Datensatzes
CF_SEED_THEME=radsport docker compose -f deploy/compose.yaml --profile tools run --rm seed
# Triathlonverein mit zwei Jahren Vorlauf für Vorführinstanzen; eigene Namen über CF_SEED_DATA (docs/betrieb/testdaten.md)
CF_SEED_THEME=triathlon docker compose -f deploy/compose.yaml --profile tools run --rm seed
```

- Echte Vereinsnamen, Orte und Wettkämpfe für eine Vorführinstanz stehen nur in der Datei für `CF_SEED_DATA` auf dem
  Server, nie im Repo. E2E und pytest laufen gegen den Standard-Seed.

- Mit Anhängen (S3) testen: `deploy/gen-env.sh` schaltet im Testmodus VaultS3 ein (`COMPOSE_PROFILES=zitadel,s3`,
  Dienst `s3`, `CF_S3_ENDPOINT=http://s3:9000`, `CF_S3_PRESIGN=false`: die API reicht Dateien durch, weil Geräte den
  Dienst nicht erreichen). Bestehende `.env` ohne diese Zeilen: die Zeilen aus `gen-env.sh` übernehmen, dann
  `docker compose -f deploy/compose.yaml up -d s3 api worker`. Den Bucket legen API und Seed selbst an
  (`python -m clubforge.storage ensure-bucket`), `python -m clubforge.storage check` prüft die Verbindung. Ohne S3
  (`CF_S3=off` beim Erzeugen oder `CF_S3_ENDPOINT` leer) meldet das Manifest `attachments: false`; die S3-Tests in
  `test_attachments.py` werden dann übersprungen, alle anderen laufen. Die Server-Tests müssen in beiden Fällen grün sein.
- Grenzen je Person in der App (`app_limits.py`, `CF_APP_RATE_LIMIT`, Standard 600/min) sind im Testmodus aus: Die Tests handeln viel
  schneller als Menschen. Einer bestehenden Test-`.env` fehlt die Zeile `CF_APP_RATE_LIMIT=0`, sonst scheitern Tests mit `429`.
- Mit Karten testen: `deploy/maps.sh --bbox 8.30,48.95,8.50,49.08 --maxzoom 14` lädt einen kleinen Ausschnitt (7 MB, dort
  liegen die Orte und Strecken des Testvereins). Ohne Karte meldet das Manifest `maps: false`, `test_maps.py` wird
  übersprungen und `28-karten` prüft die Linie ohne Hintergrund; beide Fälle müssen grün sein.
- Änderungen am Server-Code verlangen einen neuen Image-Build (`up -d --build`); nur `server/tests/` ist
  als Volume eingebunden.
  Das gemeinsame Image bauen die Dienste `migrate` und `web` (`build api` meldet „No services to build“). Der Dienst
  `tests` hat ein eigenes Image (Dockerfile-Ziel `test`, Tag `…-test`: Laufzeit-Server plus pytest), das Compose bei jedem
  `run` aus dem Cache baut; das Laufzeit-Image enthält weder pytest noch `server/tests`.
- Zitadel läuft als Postgres-Rolle `zitadel`, nicht als Superuser: Der Dienst `prepare` (`deploy/postgres/prepare.sh`)
  legt sie bei jedem Start an und schreibt den Zugang ins Volume `zitadel-db`. Die API sieht vom Volume
  `zitadel-bootstrap` nur `oidc.json` (Volume `zitadel-oidc`), nie die Admin-PAT; `/keys` ist im Worker nur lesbar.
- Läuft ein zweiter Stack mit Override (z. B. in einem Worktree), brauchen auch `deploy/*.sh` das Override in
  `COMPOSE_FILE`: Ohne startet Compose das Projekt aus `deploy/.env` neu und räumt dabei dessen Netz ab. Auf einem frischen
  Stack erst `…/api/v1/auth/jwks.json` abrufen, bevor `tests` läuft (der Signierschlüssel entsteht beim ersten Abruf,
  `/keys` ist im Test-Container nur lesbar).
- Schema ändern heißt neue Alembic-Migration in `server/alembic/versions/` (fortlaufend, nächste freie Nummer:
  `ls server/alembic/versions`).
  Der Dienst `migrate` führt `alembic upgrade head` beim Start aus. Bestehende Migrationen nicht umschreiben.
- TypeScript: `pnpm typecheck` und `pnpm test` (Workspace `apps/*`, `packages/*`). Pakete installiert der
  Docker-Build des Web-Exports (`pnpm install --frozen-lockfile`); `pnpm-lock.yaml` immer mit einchecken.
- Wann welche Tests laufen (die langen Läufe erst, wenn ein Paket fertig ist):
  1. Während der Arbeit: `pnpm typecheck`, `pnpm test`, ruff und die Server-Tests der geänderten Datei.
  2. Paket fertig (was zusammen in einen PR geht): einmal bauen, dann die betroffenen Server- und E2E-Tests. Schlägt etwas
     fehl, nur diesen Test wiederholen.
  3. Im PR: Die ganze Server-Suite läuft in der CI und muss vor dem Merge grün sein. Bei größeren Änderungen (z. B.
     Migrationen, Rechte, Sync) schlägt ein Agent vor, Server-Suite und E2E vorher lokal laufen zu lassen, und startet sie
     erst nach Zustimmung.
- Android-App: `scripts/app-emulator.sh` und `scripts/app-test.sh` fahren die Maestro-Abläufe aus `apps/mobile/.maestro` gegen
  den Teststack ([docs/app-tests.md](docs/app-tests.md)). Bei Änderungen an Anmeldung, Sync, Navigation, Anhängen und nativen
  Paketen vor dem Merge laufen lassen; in der CI laufen sie noch nicht.
- Das Image (`docker compose -f deploy/compose.yaml build web`, enthält den Web-Export)
  muss bauen, wenn `apps/mobile` oder `packages/core` betroffen sind.

## Versionen

- Quelle ist `VERSION`. Nie einzelne Dateien von Hand umnummerieren: `scripts/set-version.sh <x.y.z>`, danach
  `scripts/check-version.sh` (läuft in der CI). Regeln, Kompatibilität (`min_app_version`) und Release-Ablauf:
  [docs/versionen.md](docs/versionen.md). Nutzersichtbare Änderungen kommen in `CHANGELOG.md` unter „Unveröffentlicht“.

## Konventionen im Code

### Schreiben nur über Commands

- Der Client schreibt **nie** direkt in synchronisierte Tabellen mit Wirkung auf den Server. Jede Änderung
  ist ein Command: eine lokale Transaktion schreibt die optimistische Änderung plus genau einen Eintrag in
  `command_queue` (und `pending_command`); der Connector (`packages/core/src/connector.ts`) schickt ihn an
  `POST /api/v1/commands/{name}`. Vorlage: `packages/core/src/commands.ts`.
- Neuer Command heißt: Payload-Typ in `CommandPayloads` (core), Pydantic-Modell und Handler im Modul des Bereichs,
  eingetragen in `HANDLERS` (`server/clubforge/commands.py`), Test in `server/tests`. Commands sind idempotent über den
  Idempotency-Key (die UUIDv7 des Queue-Eintrags).
- `command_log` hält die Antwort 30 Tage (danach nur Status und Code), den Schlüssel `commands.key_retention()` lang
  (180 Tage); ältere UUIDv7-Schlüssel lehnt `run` mit `410 command_expired` ab (`commands.housekeeping`). Kein Audit:
  Was nachvollziehbar bleiben muss, gehört ins Audit-Log (`audit.write`).
- Der Server prüft Rechte selbst (`authz.db_*`, RLS), nie dem Client vertrauen.
- Fachliche Ereignisse über `outbox.emit(...)` in **derselben** Transaktion wie die Fachdaten; Folgen
  (z. B. Benachrichtigungen) gehören in Consumer im Worker, nicht in den Command-Handler. Jedes Ereignis läuft im
  Consumer in einem Savepoint; wirft es, zählt `event_dead_letter` die Versuche, nach `worker.MAX_ATTEMPTS` wird es
  übersprungen (dort nachsehen, wenn Benachrichtigungen fehlen). Push und Mail stellt ein eigener Faden zu
  (`worker.delivery_loop`), gesendet wird außerhalb einer Transaktion.
- Selbstlöschende Nachrichten (F-CHAT-09): `message.expires_at` setzt der Trigger beim Insert; der stündliche Löschjob
  `worker.expire_messages` löscht hart. Vor dem Löschen ruft er `cf_before_message_expiry(ids)` auf, den Haken für die
  Kopie gemeldeter Nachrichten (P6). `reply_to_id` darf ins Leere zeigen.

### Begriffe und Vereinsfarben

- Der Begriff für Gruppen steht nie fest in Texten (Standard „Gruppe“, im Code und in Tabellen `rudel`; „Rudel“ ist nur
  der Begriff eines Vereins): Bildschirme holen `useTerms()` (apps/mobile/src/clubs/branding.tsx) und formulieren mit
  Artikel und Fall (`g.the.dat`, `g.this.gen`, `g.in`, `g.compound` für „…-Admin“); feste Texte in `core` tragen
  Platzhalter (`{the.dat}`, `fmtTerms`). Der Server schreibt Texte über `settings.club.group` (`clubforge/terms.py`, gleiche
  Regeln). Das Geschlecht des Wortes steht im Manifest (`terms.de["group.gender"]`, Server `CLUB_GROUP_GENDER`: n/f/m).
  Testverein, Seed und Tests nutzen die neutralen Grundbegriffe; Umbenennungen prüfen Tests mit eigenem Begriff (z. B. „Team“).
  Routen und Bezeichner (`/groups`, `rudel_id`) bleiben.
- Dunkle Flächen und Textfarben leitet `buildTheme` (packages/core/src/theme.ts) aus dem Dunkel-Hintergrund des Vereins ab
  und bringt Text auf WCAG AA (`color.ts`); neue Farbpaarungen gehören in `themePairs` und damit in den Test.

- Die Mehrvereins-App (`MULTI_CLUB`) trägt ohne aktiven Verein und in ihrem Gerüst (Verein verbinden, Vereinswechsel-Sheet)
  die Marke clubforge: `CLUBFORGE_BRANDING` (`branding.tsx`, `ClubforgeScope`) schaltet `useTheme` auf `buildClubforgeTheme`
  (core, Ember/Tinte/Papier, AA im Test) und die Überschriften auf `SERIF`. Im Verein gelten dessen Farben, Logo und Fjalla/Lato.
  Icon, Splash und Gerätename „clubforge“ kommen aus `app.config.ts` (nur Mehrvereins-Build); Grafiken: `assets/brand/*.svg`,
  PNGs mit `apps/mobile/scripts/build-brand-assets.sh`. Web und Einzel-Vereins-Builds bleiben im Vereinsdesign.

### Dialoge, Zurück und Entwürfe in der App

- `Modal` aus react-native nur über `AppModal` (`ui/modal.tsx`, `app-modal.test.ts` prüft es), Blätter von unten über `Sheet` (`ui/sheet.tsx`:
  Griff, Herunterziehen, „Schließen“ als `<testID>-close`, Fuß). Zieht der Inhalt selbst senkrecht (Uhrzeit-Rad): `dragContent={false}`.
- Zurück: Ein eigener Kopf mit Pfeil meldet sein Ziel mit `useBackTarget` (`ui/back.ts`), sonst fehlt dort das Zurückwischen (`ui/edge-back.tsx`);
  `NavyHeader` tut es selbst. Formulare mit Eingaben, die verloren gehen können, rufen `useDraftGuard(werte)`. Wer von überall aus die Seite
  wechselt (Leisten, Kopf, Mitteilungen), tut es in `leave(() => …)`; nach dem Speichern geht es ohne `leave` weiter.
- Gesten in den Chats (nur App, Schwellen und Bedingungen in `core/chat-gestures.ts`): Chatzeile wischen `ui/chat-row-swipe.tsx`, Nachricht zum
  Antworten ziehen `ui/reply-drag.tsx`. Je Liste ein `PanResponder` außen herum, die Zeile meldet sich mit `onTouchStart`; nie einer je Zeile (Kosten,
  und bei offener Tastatur fragt React Native die Zeilen nicht mehr). Jede Geste braucht einen Knopf und eine `accessibilityAction` mit derselben Wirkung.
  Was in einer Nachricht selbst waagrecht scrollt, hält das Ziehen mit `useKeepReplyDragOff` fern.
- Archivierte Chats: `/chats/archive` ist dieselbe Liste (`ChatsList`) mit `Q_CHATS_ARCHIVED`; Bedingungen dort, in `Q_CHATS` und in
  `Q_CHATS_ARCHIVED_COUNT` gemeinsam ändern. Neben der Unterhaltung entscheidet `showsArchive`, welche Liste links steht. Archivieren und
  Zurückholen nur über `useArchiveChat` (Command, Hinweis und „Rückgängig“ in `ui/undo-hint.tsx`).
- Listen, zu denen man zurückkehrt: `<Screen remember=…>`, Filter dazu mit `useRemembered`. Hängen sie an IDs, gehört die Person in den Schlüssel.
- Gesten an Terminzeilen, Monat und Leiste (nur App, im Web nur Knöpfe): Schwellen, Richtung und was erlaubt ist stehen in `row-gestures.ts` (core).
  Jede ist nur eine Abkürzung zu Knöpfen und beginnt nie vor der Zurück-Geste vom Rand. Eine Terminzeile nimmt `useRowGestures` und `SwipeRow`
  (`ui/row-answers.tsx`, `ui/swipe-row.tsx`), dieselben Aktionen gehen als `accessibilityActions` an VoiceOver und TalkBack. Gewischte Antworten
  laufen wie auf „Heute“ über `holdAnswer`; zurücknehmen nur mit `takeBack` (`src/answers.tsx`), damit alle Anzeigen loslassen. Was ein zweiter Tipp
  auf den aktiven Reiter tut, meldet eine Seite mit `useTabAgain`; nach oben scrollt `Screen` selbst.

### Benachrichtigungen (Migration `0010`)

- Wer wann was bekommt, steht als Tabelle in `server/clubforge/notify_rules.py` (Regel-Matrix, SPEC.md § 5): auslösende
  Ereignisse, Empfänger-Funktion (`notify_recipients.py`), Standardkanäle Push/Mail/Glocke. Die Entscheidung je Person
  (`notify_model.decide`) ist eine reine Funktion mit Uhr als Parameter. Der Consumer `notify.notifications` schreibt
  Glocke (`notification`) und Zustellaufträge (`notification_delivery`, nie im Sync) mit deterministischen IDs.
  Neues Ereignis in der Matrix: Zeile in `notify_rules.py`, Spiegel in `packages/core/src/notification-matrix.ts`.
- Eine Person speichert nur Abweichungen vom Standard (`notification_pref`, `conversation_participant.notify_level`
  mit NULL = Standard der Art, `member_setting` für die Ruhezeit). Die App liest den aktuellen Stand beim Umschalten
  in der Transaktion (`toggleNotificationChannel`), nicht aus dem letzten Rendern.

### Zustellung: Push und Mail (Migration `0011`)

- Der Zustell-Job `server/clubforge/delivery.py` läuft im eigenen Faden des Workers (`delivery_loop`) und arbeitet fällige
  `notification_delivery` ab (`FOR UPDATE SKIP LOCKED`, Lease, Backoff, höchstens 5 Versuche). Er prüft vor dem Senden
  erneut (Person aktiv, Nachricht noch da und für die Person lesbar, nicht in Prüfung, Autor:in nicht blockiert, „nur
  wenn ungelesen“) und verwirft sonst mit einem `reason`. Fehlt ein Gerät noch, bleibt der Auftrag `pending`; `done_subs`
  nennt die erledigten Abos, `sent_at` steht ab dem ersten Gerät, das die Nachricht bekam (Migration `0058`).
- Web Push (`push.py`): VAPID-Schlüssel liegt im Schlüsselverzeichnis (`keys.vapid_key`), Abos in `push_subscription`
  (nur über `cf_push_subscribe` anlegbar, nicht im Sync). **Endpunkte sind Eingaben von Clients:** nur bekannte
  Push-Dienste per https, keine Weiterleitungen (`push.endpoint_allowed`); eigene Ziele nur in Tests über
  `CF_PUSH_EXTRA_HOSTS`. Alles, was der Server an fremde Adressen schickt, geht über `netguard` (geprüfte IP, Gesamtfrist). Den Service Worker liefert `apps/mobile/public/sw.js` aus.
- Mail (`mail.py`): SMTP über `CF_SMTP_*`, ohne Host wird nichts versendet. Im Testsystem ist das der Mailpit-Container
  (`docker compose --profile tools up -d mailpit`, `CF_SMTP_HOST=mailpit` in `deploy/.env`), nie ein echter Relay.
  Jede Mail trägt `List-Unsubscribe` mit signiertem Token pro Person, Mailtyp und Versandtag (POST ohne Login, gilt
  13 Monate und nur für aktive Mitglieder).
- Grenzen je Anschluss: `login_email.over_limit` mit `_client_ip` (IPv6 als /64). Interne Adressen bekommen das Zehnfache,
  weil dahinter alle stehen; die echte Adresse liefert Caddy hinter einem Proxy aus `CF_TRUSTED_PROXIES`. Grenzen je
  Mailadresse zählen `mail_key`, nie die Schreibweise.
- Tests: `test_delivery.py` legt Aufträge eine Stunde in der Zukunft an und lässt den Job mit vorgegebener Uhr laufen;
  der Worker des Stacks fasst sie so nicht an. pytest und E2E nie gleichzeitig laufen lassen: beide ändern die
  Einstellungen derselben Testpersonen.
- Mail-Zusammenfassung (`digest.py`, Migration `0029`): eine Zeile in `notification_delivery` mit `rule_key = 'digest'`,
  `tag` = Zeitraum (`daily:2026-10-15`, `weekly:2026-W42`), ID `stable("digest", person, tag)`, Inhalt als JSON im `body`;
  die Mail baut erst der Zustell-Job (`mail.build_digest_mail`). Leere Zusammenfassungen stehen als `suppressed`/`empty`
  da, damit der Zeitraum erledigt ist. Inhalt nur, was die Person sieht: der Worker hat BYPASSRLS, `digest.collect` setzt
  deshalb `app.member_id` und prüft mit denselben Ausdrücken wie die RLS (`cf_visible_*`, `cf_my_conversation_ids`,
  `participant_ids` der Nachricht). Die Spike-Funktionen `cf_can_see_*` gibt es seit `0029` nicht mehr; für
  Sichtbarkeit im Worker diesen Weg nehmen. Texte selbstlöschender Nachrichten nie. Angelegt in Stücken (`CHUNK`), nach
  dem Versand leert `housekeeping` den Inhalt. Tests lassen `create_digests` mit fester Uhr in der Zukunft laufen.

### Desktop-App und Push-Gateway (SPEC-desktop, ADR 0002)

- Die Desktop-App (`apps/desktop`, Tauri 2) bündelt den Web-Export aus `apps/mobile` mit `EXPO_PUBLIC_DESKTOP=1`
  (`pnpm --filter @clubforge/mobile export:desktop` → `dist-desktop`). Metro nimmt dort `x.desktop.ts(x)` statt
  `x.web.ts(x)`; neue Desktop-Fassungen in `src/desktop/parity.ts` eintragen. Was im Web am eigenen Ursprung hängt
  (relative API, Manifest, Teilen-Links), prüft `SAME_ORIGIN`, nicht `Platform.OS === 'web'`. Native Builds wie iOS:
  lokal auf dem Mac (`apps/desktop/scripts/build-macos.sh`), Windows nur über `.github/workflows/desktop.yml`.
- Unter `tauri://` (WKWebView) laden Worker nichts vom eigenen Ursprung nach und SharedWorker haben kein IndexedDB:
  `export-desktop.mjs` bündelt den PowerSync-Worker mit eingebetteter wasm-Datei, `powersync.desktop.ts` öffnet ohne
  Mehr-Tab-Modus. Ein PowerSync-Update prüft dieser Schritt mit; Deep Links und Mitteilungen nur aus der installierten App.
- Push-Gateway `clubforge.pushgw` (Compose-Dienst `push-gateway`, Profil gleichen Namens): Instanzen schicken
  unverändert Web Push, `CF_PUSH_GATEWAY` meldet es im Manifest und erlaubt seinen Host in `push.endpoint_allowed`.
  Das Gateway kennt keine Inhalte (RFC 8291), Fehler nur als Code. Tests starten es im Testprozess (`test_pushgw.py`).
  Handys (`apns.py`, `fcm.py`, `relay.py`): sofort weiterreichen, nie ablegen. `410` nur bei Gründen, die das Ziel ausdrücklich
  für ungültig erklären (löscht Gerät und Abos), eigene Fehler immer `503` oder `429`. Neue Spalten in der SQLite-Datei
  über `store.MIGRATIONS`. Tests sprechen nur mit `push_fakes.py`, nie mit Apple oder Google. `push_gateway.py` fragt die
  Transporte im Speicher der API ab; das Manifest wartet nie darauf.
- API: CORS nur für `CF_DESKTOP_ORIGINS`, nie mit `allow_credentials` (Cookie-Sitzung und `X-CF-CSRF` bleiben dem Web).

### Mitteilungen in der App (iOS, Android)

- Modul `apps/mobile/modules/push-crypto`: `ios/Shared` übersetzen App **und** Notification Service Extension (`ios/Extension`), Android zeigt im
  eigenen `PushMessagingService`. Entschlüsselung und Nutzlast prüfen Swift, Kotlin und Rust gegen `vectors.json`; Änderungen am Format zuerst dort.
  Android zeigt **immer** eine Mitteilung (sonst stuft FCM herab), im Fehlerfall den Platzhalter. Nie Inhalte ins Log.
- Schlüssel je Verein liegen in der Keychain-Gruppe `<App>.pushkeys` bzw. in einer mit dem Keystore verschlüsselten Datei, nie Anmelde-Tokens.
  Die eigene App-ID bleibt der **erste** Eintrag in `keychain-access-groups`: Dort landet alles ohne genannte Gruppe, auch das Refresh-Token.
- Ziele, Rechte und Dienst trägt `apps/mobile/plugins/with-native-push.js` beim Prebuild ein (`CF_NATIVE_PUSH=0` baut ohne), nie von Hand in `ios/`.
- Ablauf in `packages/core/src/native-push.ts` (ein Gerät je Gateway, ein Endpunkt je Verein, Tests gegen ein nachgebautes Gateway), Bindung in
  `push.native.ts` und `desktop-shell.native.tsx`. Ohne Transport im Manifest ist `pushSupport()` `unsupported`, die Oberfläche zeigt dann nichts.
- iOS meldet das Token nach **jeder** Abfrage: Darauf nur über `tokenChanged` reagieren, sonst fragt die App ihren Server endlos ab.
- Endet eine Sitzung, enden die Mitteilungen: In der App ruft `session.tsx` `leavePush` mit dem Host dieser Sitzung auf, auf dem Server löscht
  `cf_end_push` (Migration `0059`) die Abos. Ein neuer Weg, Sitzungen anderer zu beenden, tut es ebenso.
- Ohne `tag` ist die ID des Auftrags (`id` im Inhalt, `Topic` in der Kopfzeile) der Anzeigeschlüssel, damit eine Wiederholung ersetzt.
- Zahl am App-Symbol: `Q_APP_BADGE` (core) und `server/clubforge/badge.py` rechnen dasselbe, Fälle in `server/tests/badge_cases.json`. Immer beide ändern.
  Der Server rechnet nur, wenn ein Abo am Gateway hängt (`push.via_gateway`).

### Neuigkeiten (Migration `0016`)

- `news_post` trägt `aud_club`/`aud_rudel` (Trigger `cf_refresh_news_row`) nur, solange veröffentlicht; Entwürfe gehen über
  `author_id` nur an die verfassende Person. Veröffentlicht wird über die Spalte `published` (Command oder
  `news.publish_due` im Worker), nie über `now()` im Stream. `rudel_ids` ist die Anzeige-Kopie der nicht privaten
  Ziel-Rudel, wie `event.rudel_ids` (Migration `0045`); private Ziele bekommen nur ihre Mitglieder über `event_rudel` bzw.
  `news_post_rudel` (Stream `rudel_mine`, Neuigkeiten erst veröffentlicht). Die App liest Ziele nur über
  `eventTargets`/`newsTargets` (core), nie `rudel_ids` allein; Bearbeiten lädt die Ziele über REST.
- `publish_due` prüft die Rechte beim Veröffentlichen erneut (aktiv, `NEWS_POST`, bei „Wichtig“ die Vereinsrolle); fehlen
  sie, bleibt die Neuigkeit Entwurf und die Glocke meldet es (`news_not_published`). Nach dem Veröffentlichen ist die
  Zielgruppe fest (`audience_locked`). Zustellungen zu gelöschten Neuigkeiten verwirft `delivery._precheck`, die
  Glocken-Einträge räumt der Consumer bei `NewsDeleted` ab.
- Kommentare sind eine Unterhaltung `kind = 'news'` (ID `stable("news_chat", post)`, entsteht mit dem ersten Kommentar).
  Ihre Nachrichten reisen über die `aud_*`-Abfragen der Termin-Streams mit; `aud_members` = verfassende Person. Die
  Chat-Liste zeigt sie nicht, sie stehen bei der Neuigkeit. Umfragen gibt es dort nicht (`poll.create` lehnt ab).
- `0016` ersetzt `conversation_kind_check`, `conversation_scope_check`, `cf_my_conversation_ids` und
  `cf_conversation_readers` auf dem Stand von `0014` (Mitfahrten) sowie `cf_trg_conversation_insert` (Stand `0007`);
  wer diese Objekte später ersetzt, übernimmt die Blöcke „Mitfahrten (0014)“ und „Neuigkeiten (0016)“.
- Eine Regel mit `mail_forced` (Neuigkeit „Wichtig“) schickt die Mail unabhängig von der Einstellung; die Abmeldung per
  `List-Unsubscribe` erklärt das, statt eine wirkungslose Einstellung zu speichern. In der App: `MatrixRow.forced`.

### Anhänge (Migration `0022`)

- Die Datei liegt in S3 (`files/{yyyy}/{mm}/{file_id}/{variant}`, Jahr und Monat aus der UUIDv7; Testverein unter
  `files/seed/`), nie in Postgres. `file` kennt nur der Server (RLS: nur wer hochgeladen hat, kein Sync); `attachment`
  hängt sie an einen Besitzer (`owner_type`: `event`, `occurrence`, `message`, `news_post`, `member`, `rudel`) und kopiert die
  Metadaten, damit nur diese Tabelle aufs Gerät muss. `route` ist die ausgewertete Strecke einer GPX-Datei.
- Hochladen geht nur online (`POST /api/v1/files`, Rohdaten im Body); `attachment.add` hängt die Datei danach an, auch aus
  der Offline-Warteschlange. Der Server prüft den Inhalt per Magic Bytes, kodiert Bilder als WebP neu (EXIF und GPS weg)
  und liest GPX nur mit defusedxml (DTD und Entitäten → 422). Gespeichert wird nie das Original einer GPX-Datei: ohne
  Strecke ein leeres, neu geschriebenes GPX, kein GPX → 415. Lesen: `GET /files/{id}/url` liefert nach der RLS-Prüfung
  eine 5 Minuten gültige URL (vorsigniert bei S3 oder `/raw` mit HMAC, je nach `CF_S3_PRESIGN`). Inline nur WebP, alles
  andere als Download: `/raw` mit `nosniff` und `files.CSP`, vorsigniert mit `response-content-disposition`/`-type`.
  Wer daran etwas ändert, prüft beide Modi (`test_raw_headers_block_scripts`, `test_presigned_urls_force_download_…`).
- Vor dem Hochladen bereitet `image-prepare` Bilder vor: im Web auf 2048 px verkleinern (`SHRINK` in core, passend zu
  `FULL_PX` auf dem Server) und HEIC umwandeln, nativ nur HEIC. Die Prüfungen des Servers bleiben maßgeblich. Dateien, die
  schon da sind (eingefügt, hineingezogen), gehen über `useUploads().add`, im Chat angebunden in `ui/file-drop.ts` (nur Web).
- Originalgröße (Migration `0049`, F-CHAT-03 AK7): `POST /files?original=1` legt neben `full` und `preview` die Variante
  `original` ab (`files._original`: Format und Auflösung der Quelle, neu kodiert, nur Farbprofil und Drehmarke bleiben;
  nicht drehen, das kostet bei JPEG Qualität; Änderungen am Kodieren mit 24 Megapixeln messen, zwei Bilder zugleich
  müssen in das `mem_limit` der API passen). Sie ist nie ein eigener Anhang, damit Moderation, Löschen und
  Anonymisierung ohne eigenen Weg gelten (`test_original_goes_with_the_image`), und kommt nur mit `download=1`, nie inline.
  Merker am Anhang: `original_mime` (nicht im Sync); `file.original_size` zählt im Kontingent. In der App
  `useUploads().setOriginal`, sichtbar nur mit `<StagedList original>` (Chat, Neuigkeiten, Termine). Am Termin
  hängen Dateien sofort an, nur Bilder mit Schalter warten auf „Anhängen“ (`pick({ hold: true })`, dann `uploaded`). Die
  nicht gesendete Fassung verwirft die App (`DELETE /files/uploads/{file_id}`), sonst liefe das Kontingent voll.
- Speicher je Person (`files.person_gb` in der Vereinskonfiguration, Standard 2 GB): `files._quota` summiert alle Zeilen in
  `file` einer Person, ohne Unterschied nach Art. Neue Medien laufen wie Videos über `file` und zählen damit mit; liegt etwas
  zusätzlich zu `size` in S3 (wie `original_size`), gehört es in die Summe. Kein eigenes Limit je Medienart daneben.
- Bucket-Schlüssel wie `message_reaction`: `attachment` und `route` übernehmen `conversation_id`, `rudel_id`,
  `participant_ids`, `aud_*` und `in_window` ihres Besitzers per Trigger (`cf_attachment_scope`); Änderungen am
  Besitzer ziehen nach. `in_window_committed` trennt im Stream der Zusagen Termine (immer) von Nachrichten (nur im
  Fenster), weil Streams kein OR kennen. Neue Besitzerart: `cf_attachment_scope`, die Policy `ATTACHMENT_READ`,
  `authz.attachment`, die Streams und die Lösch-Trigger gemeinsam ändern.
- Löschen: Besitzer weg (auch weich gelöschte Nachricht und abgelaufene Nachricht) → Anhänge weg, `file.purge_after`
  gesetzt (bei weich gelöschten Nachrichten +30 Tage); der Worker (`files.purge_files`) löscht ab dann aus S3. Nie
  angehängte Uploads nach 7 Tagen (`ORPHAN_AFTER`); sie zählen bis dahin im Upload-Kontingent (`QUOTA_*`, 429). Fremde Anhänge entfernt die Moderation über `cf_remove_attachment` (DEFINER).
- Großansicht (`ui/image-viewer.tsx`): blättert durch eine `ImageList`, die der Ort des Bildes füllt und laufend ändert.
  `ImageGallery` nimmt ihre eigenen Bilder; der Chat stellt per `ImageListContext` eine für die ganze Unterhaltung, die
  `ui/chat-images.tsx` nur füllt, solange die Ansicht offen ist (`GET …/messages?images=true` für ältere). Welche Bilder
  zählen, entscheiden `foldedAs` und `showsAttachments` in core, dieselben wie in der Nachrichtenzeile: Wer dort eine
  Regel ändert, ändert beide.
- Verlauf vom Server (`chats.history`) liefert Anhänge in den Spalten von `ATTACHMENT_COLUMNS` (core); neue Spalten an
  beiden Stellen (`test_history_brings_attachments_in_the_shape_of_the_app`). Von Ausgeblendetem nur
  `authz.held_columns`.
- Nachrichten: `message.send` nimmt die Anhänge mit (`attachments: [{id, file_id}]`, in derselben Transaktion);
  nur so darf `body` leer sein. Fehlt eine Datei (abgelaufen), wird sie übersprungen (`skipped_attachments` im
  Ergebnis), der Text kommt an. Unter „Wird geprüft“ oder entfernt nimmt eine Nachricht keine Anhänge an. Vorschau ohne Text: `attachment_preview` (Server) und `attachmentPreview` (core)
  gemeinsam ändern. Andere Besitzer hängen per `attachment.add` an.
- Strecken am Termin ersetzen die des Events (App: `mergeOccurrenceAttachments`, Server: `track_changed`); eine
  unlesbare GPX-Datei (`status = failed`) zählt nicht als Strecke.
- Melden: `attachment` ist ein Meldeziel (`moderation.AttachmentTarget`, Zeile in `report_target_type`), zuständig
  wie der Besitzer; Prüfende lesen und entfernen über `cf_reported_attachments`/`cf_moderate_attachment` (DEFINER,
  prüfen `cf_reviews`); `cf_reported_attachments` liefert auch die Anhänge gemeldeter Nachrichten und Neuigkeiten, der
  Snapshot einer Nachricht nennt sie. Entfernt die Moderation eine Neuigkeit, gehen ihre Anhänge mit
  (`NewsTarget.remove`, Dateien nach 30 Tagen); entfernte Nachrichten nehmen ihre Anhänge über den Lösch-Trigger mit,
  entfernte Profile ihr Profilbild (`cf_moderate_profile`, Stand `0080`).
- Profilbilder nur aktiver Mitglieder (`aud_club` folgt `member.status` und `app_deletion_at`,
  Trigger `member_attachments`).
- Gruppenbild (`owner_type = 'rudel'`, Migration `0098`): wie das Profilbild `purpose = avatar` (512/128 px, eines je Besitzer,
  `files.AVATAR_OWNERS`), sichtbar wie die Gruppe (`aud_club`, privat `aud_rudel`), daher ohne eigene Stream-Abfrage. Ändern
  prüft `files._owner_check` wie `rudel.ADMIN_FIELDS`, auch für die Person, die es hochgeladen hat. Archivieren löscht es per
  Trigger. Die App schneidet vor dem Hochladen zu (`ui/image-crop.tsx`) und bietet es nur bei `group_images` im Manifest an.
- Aufrufbare DEFINER-Funktionen: `REVOKE ALL … FROM PUBLIC, cf_api, cf_worker` (die Standardrechte aus initdb geben
  sonst allen alles), dann `GRANT EXECUTE` nur an cf_api für das, was die API aufruft.
- Allgemein (Härtung in `0029`): Keine DEFINER-Funktion in public darf PUBLIC oder einer anderen Rolle als Eigentümer,
  cf_api und cf_worker gehören; eine neue Migration mit DEFINER-Funktion entzieht PUBLIC selbst
  (`REVOKE EXECUTE … FROM PUBLIC`). `tests/test_definer_grants.py` prüft das für alle. PowerSync ruft keine Funktion auf.
- Härtung in `0043`: DEFINER-Funktionen tragen `SET search_path = public, pg_temp` (Test prüft es). cf_api führt nur die
  Positivliste `API_MAY_EXECUTE` in `test_definer_grants.py` aus; eine neue Funktion, die nur Trigger oder andere
  DEFINER-Funktionen brauchen, entzieht cf_api das Recht in der Migration, Trigger-Funktionen auch cf_worker. `member`
  hat für cf_api nur Spaltenrechte: neue Spalten brauchen `GRANT SELECT (spalte) ON member TO cf_api`; E-Mail,
  `zitadel_sub`, Sperrgrund, `idp_email` und `external_id` liest die API nur über `cf_member_private()` (Person selbst,
  Vereins-Admins). Schreib-Policies: UPDATE prüft `WITH CHECK` wie USING; neue Policies nie mit `WITH CHECK (true)`.
  Meldungen liest per RLS nur, wer prüft; die meldende Person hat Stream `me` und `cf_my_report_info`.

### Textformatierung

- Eine Schreibweise für Nachrichten, Neuigkeiten, Termine, Info-Seiten, `ui.*`-Bausteine und die Ergänzung der
  Datenschutzseite: `*fett*`, `_kursiv_`, `~durchgestrichen~`, `` `Code` ``, Listen, Zitate. Die Regeln stehen in
  `packages/core/src/markdown.ts`, das Gegenstück in `server/clubforge/markdown.py`; beide nur gemeinsam ändern und den
  Fall in `server/tests/markdown_cases.json` ergänzen (Vitest und pytest lesen dieselbe Datei). Formatierung darf Inhalt
  nie verändern („Läufer*innen“, „5 €*“, „3. Januar“), beide Parser bleiben linear.
- Gespeichert und synchronisiert wird der getippte Text. Wer Nachrichten kürzt oder außerhalb der Blase zeigt, nimmt
  Klartext: `markdownToPlain(body, { chat: true })` bzw. `to_plain(body, chat=True)`, lange Texte ohne `chat`.
  Moderation, Datenexport und Bearbeiten behalten den Originaltext.

### Vereinskonfiguration und Module (Migration `0023`)

- Was sich je Verein unterscheidet, ist Konfiguration, nie Code: `club_setting` (Schlüssel → JSON, im Stream `club` an
  alle Mitglieder) mit dem Katalog in `server/clubforge/club_config.py` (pydantic, `CATALOG`); Spiegel und Lesehilfen in
  `packages/core/src/club-config.ts`. Neuer Schlüssel: Modell in `CATALOG`, Typ in `ClubConfig`, Lesehilfe mit neutralem
  Standard in beiden. Geschrieben wird nur über `config.set`/`config.unset` (Vereins-Admin, geprüft, `ClubConfigChanged`);
  vereinsspezifische Startwerte (z. B. Sportarten) gehören in `seed.py`, nicht in den Code.
- Lesen: im Request `club_config.load(conn)`, außerhalb (Manifest, `Club.group`) `club_config.cached()` (5 s). Das
  Manifest legt die Marke aus der DB über die `CLUB_*`-Werte. Die App liest `useClubConfig()`, `useAllTerms()`
  (`t.event.one`, `t.member.other` …) und `useModule('rides')` aus `apps/mobile/src/club-config.tsx`.
- Module (`club_config.MODULES`): Ein neues Command eines Moduls gehört in `MODULE_COMMANDS`, ein REST-Router bekommt
  `dependencies=[club_config.module_gate("…")]`, eine Teilfunktion ruft `require_module(conn, "…")`; Antwort ist
  `Problem` `module_disabled`. Schreiben in Unterhaltungen eines Moduls (DM, Kommentare, Fahrt-Chat) prüft
  `require_conversation` in `message.send`. Die App blendet aus, Daten bleiben und werden weiter synchronisiert.
  `CF_MODULES` ist nur der Startwert. Was technisch nicht geht (Anhänge ohne S3), steht in `club_config.unavailable()`
  und im Manifest unter `unavailable`; ein Router mit eigener technischer Antwort (files: 503 `attachments_off`)
  prüft nur den Schalter (`module_gate(…, switch_only=True)`).
- Logos liegen als `club_asset` (bytea, ≤ 512 KB, sha256) in der DB, Upload über `POST /api/v1/admin/assets`
  (Magic Bytes; SVG nur über die Positivliste in `svg.py` mit defusedxml, nie über eine Sperrliste), Auslieferung
  öffentlich unter `/api/v1/branding/<sha256>`. Der Worker-Consumer `login_branding` überträgt die Marke mit dem
  Admin-PAT (Volume `zitadel-bootstrap`, nur lesend) auf die Anmeldeseite, aus der DB nur Rasterbilder.
- Was auf fremde Dienste wartet oder lange läuft, gehört in den zweiten Faden des Workers (`worker.slow_loop`:
  `SLOW_CONSUMERS`, `reindex_once`), nicht zwischen Benachrichtigungen und Zustellung. Die Neuindizierung der Suche
  nimmt ihre Aufträge aus dem Audit-Log (`search.reindex` → `search.reindexed`). Ein neuer Suchindex braucht
  `GRANT MAINTAIN ON <tabelle> TO cf_worker` (REINDEX, `test_worker_may_reindex_every_search_index`).
- Jede Admin-Aktion schreibt in derselben Transaktion einen Eintrag ins Audit-Log (`audit.write`, im Admin-Bereich über
  `club_config.audit`): stabiler `action`-Schlüssel (`bereich.verb`), Ziel, Stand vorher und nachher. Neue Schlüssel
  bekommen im Katalog eine Beschriftung (`admin.audit.action.<bereich_verb>`, Bereich unter `admin.audit.area`).
- Verwaltung im Web: `apps/mobile/app/admin/*`, Bausteine in `src/ui/admin.tsx` (`useAdminAction`, `AdminPage`). Eine neue
  Seite kommt in `useAdminAreas` (Gruppe, Symbol, Suchwörter); daraus entstehen Menü, Übersicht und Suche.
  Was nicht in den Sync darf (E-Mail, Sitzungen), kommt online über `GET /api/v1/admin/…` (nur Vereins-Admins).

### Mitgliederquelle (Migration `0024`)

- Login-Grundlage ist `member_email` (alle normalisierten Adressen aus der Quelle, `source` und `priority`), nicht
  `member.email`. `member.email` ist die erste Adresse (Login-Adresse in Zitadel), nicht eindeutig und kann NULL sein.
  Adressen immer über `member_source.normalize_email` speichern und suchen. `member_email` lesen nur die Person selbst
  und Vereins-Admins; die Login-Zuordnung (ohne Mitglieds-Kontext) geht deshalb über `cf_match_identity` (SECURITY
  DEFINER, Migration `0046`: `member_identity`, dann Adresse). Ablehnungen notiert `cf_note_login_rejection` als Konflikt.
  Wer eine geteilte Adresse benutzt, steht in `email_owner` (Migration `0089`, nur Vereins-Admins); das werten
  `cf_match_identity`, `cf_email_login_member`, `member_sync.plan(owners=…)` und `check-address` gleich aus.
- Der Abgleich (`member_sync.py`) ist `plan()` (rein, ohne DB) plus `apply()` in einer Transaktion. Er läuft im Worker
  in einem eigenen Thread (`member-sync`) unter dem Advisory Lock `cf_member_sync`; die API legt nur `sync_run`-Zeilen an
  (`queued`). Die Provisionierung nach Zitadel (`zitadel.provision`) läuft nach dem Commit und darf scheitern, ohne den
  Abgleich zurückzunehmen.
- `member_source`, `sync_run`, `sync_conflict` liest und schreibt nur ein Vereins-Admin (Policy
  `cf_is_club_admin()`); `member_email` schreibt nur der Worker. Endpunkte unter `/api/v1/admin/member-source`, nur online, nicht im Sync.
- Quellen: `easyverein`, `csv`, `service` (Migration `0087`: Dienstkonto mit `members:sync` liefert über
  `PUT /api/v1/integration/member-source`, wirksam erst nach Auswahl und Freigabe). Ein Lauf mit `trigger = 'inspect'`
  ermittelt nur Felder und Gruppen, sein Bericht enthält nie Personen. Gmail-Schreibweisen gleicht `cf_mail_key` (SQL) und
  `member_source.mail_key` (Python) an, beide gemeinsam ändern; eine genau passende Adresse geht immer vor. Die Seite liegt in
  `apps/mobile/src/member-source/`, die Auswahlregeln in `packages/core/src/member-source.ts`.
- Tests, die den Abgleich laufen lassen, nutzen eine **Wegwerf-Datenbank** (`CREATE DATABASE`, `alembic upgrade head`,
  Unterprozess mit `CF_DB_NAME`), weil der Abgleich gegen den Testverein fast alle deaktivieren würde. Die Zitadel-Tests
  laufen gegen das lokale Zitadel (Volume `zitadel-bootstrap` im Test-Container) und löschen ihre Nutzer wieder.

### Anmeldung (Migration `0046`, SPEC-anmeldung, ADR 0003)

- clubforge vermittelt die Anmeldung selbst (`login_broker.py`): Anmeldewege stehen in `auth_provider` (`email`
  eingebaut, `oidc` beliebig: Google, Microsoft, Authentik, Keycloak, Zitadel, generisch), nie im Code. Alle Wege enden in
  `login_broker.finish`: Web bekommt das Sitzungs-Cookie, App und Desktop einen Einmal-Code (`login_ticket kind = grant`,
  an ihre PKCE gebunden) auf `org.clubforge.app:/oauth/<host>` (`native_redirects`), den sie unter
  `/api/v1/auth/native/redeem` einlösen. Manifest und `/api/v1/auth/config` nennen nur verfügbare Wege
  (`ProviderCfg.available`, Gründe `no_smtp`, `zitadel_missing`, `incomplete`).
- Zuordnung: `member_identity` (Weg + `sub` → Mitglied, `origin` `login|source|admin`), sonst über die bestätigte Adresse
  in `member_email`, wenn der Weg `link_by_email` hat; mehrere aktive Treffer sind `member_conflict`. Die
  Mitgliederquelle schreibt `origin = source` (`member_sync.sync_identities`, `identity_fields`), Admins `admin`
  (Konflikt auflösen), die Person selbst `login` (Ich › Anmeldewege).
- Was den Zugang dauerhaft erweitert (Key, Anmeldeweg verknüpfen), ruft `auth.require_fresh_login(conn, session_id)` auf, bei
  mehreren Schritten beim Start und beim Abschluss; nicht selbst nachbauen. In der App führt `ui/sign-in-again.tsx` durch
  die neue Anmeldung. `session.idp_auth_at` ist das `auth_time` des Anbieters (Migration `0064`),
  `auth.IDP_AUTH_UNKNOWN`, wenn er keins nennt und keine neue Anmeldung verlangt war (`fresh`, steht im Flow-Cookie).
- Was ohne Sitzung weiter gilt (Key, Anmeldeweg), ruft vor dem Anlegen zusätzlich `auth.hold_account(conn, session_id)` auf: Sperre,
  Austritt, Konto-Löschung und „Alle Sitzungen beenden“ warten dann auf die Transaktion und beenden auch das Neue.
- Anmelden: `login_broker.check_member_may_login` hält die Person fest; Code verbrauchen (`use_ticket`) und Sitzung oder
  Einmal-Code anlegen in derselben Transaktion. Was den Zugang beendet, sperrt erst die Zeile in `member`, dann `session`,
  zuletzt `auth.end_login_tickets`; andere Reihenfolgen verklemmen sich.
- Link per Mail (`login_email.py`): `/auth/email/start` antwortet immer gleich (`202`), Grenzen zählen jede Anfrage
  (`login_attempt`), Token und Code nur gehasht, GET auf den Link zeigt nur eine Bestätigung, erst POST meldet an. Neue
  Rückleitungen nur lokal (`next`) bzw. auf die eigene App-Adresse. Notzugang: `python -m clubforge.admin login-link`
  (`deploy/admin.sh --link`).
- Wege verwalten nur Vereins-Admins über REST (`auth_providers.py`, `/api/v1/admin/auth-providers`, Audit
  `auth_provider.*`), nie als Command: Client-Geheimnisse (Fernet, `keys.derived_fernet_key`) gehören nicht in
  `command_log`. `email` lässt sich nicht löschen, der letzte aktive Weg nicht abschalten.
- Zitadel ist optional (Compose-Profil `zitadel`; Skripte `lib.sh: zitadel_on`, Python `settings.zitadel_enabled` über
  `CF_COMPOSE_PROFILES`). Code, der Zitadel braucht (Provisionierung,
  Marke der Anmeldeseite, Löschen bei der Anonymisierung), muss ohne `admin.pat`/`oidc.json` ruhig weiterlaufen
  (`zitadel.ZitadelMissing`). Der Testmodus hat Zitadel (E2E melden sich dort mit Passwort an, `login-zitadel`); den
  Mail-Weg prüfen `test_login_email.py` und `50-login-mail` über Mailpit.

### Apps mit clubforge-Anmeldung (Migrationen `0070`, `0071`, docs/apps)

- `clubforge/oidc`: `provider.py` (OpenID Connect, Aussteller `<public_url>/api/v1/oidc`), `clients.py` (Verwaltung › Apps, nur
  REST), `logout.py` (Worker-Faden `oidc`). Eine App erfährt nur, wer da ist; `cfa_`-Token gelten allein an `userinfo`. Neue
  Zugänge zur API gehören nicht hierher.
- Was hinausgeht, entscheidet allein `cf_oidc_claims`: vom Admin eingeschaltet **und** im Hinweis gesehen
  (`oidc_subject.seen_claims`). Eine neue Angabe braucht: `CLAIMS`, die Funktion, `APP_CLAIMS` (core), Texte in `apps.claim` und
  `oidc_page.notice`. Private Gruppen und geteilte Adressen nie. `member_email.confirmed_at` setzt nur `cf_confirm_email`.
- Fehler an Client oder Rückleitung zeigt eine eigene Seite, weitergeleitet wird nur an eine zeichengleich eingetragene Adresse.
- Wer den Zugang verliert: Trigger tragen in `oidc_recheck` ein, der Worker prüft den **Stand** und meldet ab. Was Zugang
  gewährt oder nimmt und neu dazukommt, braucht dort einen Trigger. Der Worker arbeitet auch bei ausgeschaltetem Modul.
- Schlüssel: `oidc-rsa-*.pem` legt nur die API an. Das Beispiel in `docs/apps/beispiele/fastapi` läuft in E2E `63-apps`.

### Karten und PDF-Vorschau (Migration `0025`)

- Kacheln sind optional wie S3: `deploy/maps.sh` füllt das Volume `maps-data` (PMTiles, `fonts/`, `sprites/v4`), Caddy
  liefert es unter `/maps/` (Range-Requests). Die API bekommt `CF_MAPS_PMTILES`, `CF_MAPS_BUILD` und `CF_MAPS_ASSETS` (leer = `/maps`); das Manifest
  meldet `maps` als Objekt (absolute URLs) oder `false`. Nur Pfade auf dem eigenen Server (`Maps.problem`: volle oder
  protokollrelative URLs schalten die Karte ab, Warnung beim Start der API). Die Kacheldatei heißt
  `basemap-<Build>.pmtiles`; `maps.sh` löscht die alte erst nach dem Umschalten. Die App prüft es in `parseManifest` (unvollständig → `false`).
- App: `src/maps.ts` (`useMaps`: Manifest und Verbindung), `src/map-style.ts` (Protomaps-Stil, deutsch),
  `ui/map-canvas.web.tsx` (maplibre-gl, per `import()` erst in Sichtweite; Worker aus `public/maplibre/`, den
  `scripts/copy-maplibre-worker.mjs` beim Export kopiert) und `ui/map-canvas.native.tsx` (MapLibre Native). Metro
  ersetzt die jeweils andere Bibliothek durch ein leeres Modul. Jeder Fehler vor dem ersten Laden fällt auf die
  SVG-Linie zurück (`RouteLine`); die Namensnennung zeichnet die App selbst (`map-attribution`).
- Kopplung Profil ↔ Karte: `positionAtDistance` skaliert die Profil-Distanz auf die vereinfachte Linie (core).
- PDF-Vorschau: `file.preview_status` (`pending`/`rendering`/`ok`/`failed`), nur für angehängte Dateien. Gerendert
  wird im Compose-Dienst `pdfrender` (`clubforge/pdfrender.py`, gleiches Image, `network_mode: none`, keine Umgebung,
  read-only, ohne Capabilities, uid 10002, nur Standardbibliothek): Austausch über das tmpfs-Volume `pdfrender`
  (`in/<id>.pdf` → `out/<id>.png|.err`, `ready` als Lebenszeichen), pdftoppm über `prlimit` mit Zeitlimit. Der Worker
  (`files.make_previews` im Faden `previews`, nicht in der Hauptschleife) markiert `rendering`, schließt die
  Transaktion, holt aus S3, wartet mit Frist und schreibt das Ergebnis in einer eigenen Transaktion. `.err` → `failed`;
  keine Antwort, S3 weg → wieder `pending` (`preview_attempts`, nach 3 `failed`); `rendering` über 10 min wird
  freigegeben. Ohne Lebenszeichen beansprucht der Worker nichts und meldet das einmal im Log; `check.sh` prüft es.
  Neue Geheimnisse oder Netz für `pdfrender` sind tabu; was er braucht, kommt über das Volume.
- Videos (Migration `0063`, F-CHAT-03 AK7): Modul `videos` (Standard aus, braucht `attachments` und den Dienst `video`,
  sonst in `unavailable`), Konfiguration `videos` = `{max_seconds, parallel}`. `POST /files/videos` streamt die Quelle
  nach S3 (Variante `source`), ohne sie zu lesen. Erst wenn sie an einer Nachricht hängt, holt `videos.loop` (Worker)
  sie über das Volume `video` zum Dienst (`clubforge/videoconv.py`, ffmpeg, Regeln wie `pdfrender`, nur Standardbibliothek)
  und legt `full` (MP4) und `preview` ab; `source` fällt weg. `attachment.video_status` ist im Sync
  (`pending`/`ok`/`failed`/`too_long`), `file.video_status` kennt zusätzlich `converting`. Abspielen per Range über
  dieselben kurzlebigen Adressen. App: `useUploads({ videoSeconds })` (nur im Chat), `ui/video.tsx`; nativ spielt das
  System ab, kein weiteres natives Modul. Grenzen stehen doppelt: `club_config.Videos` und `VIDEO_*` in core,
  `videos.max_bytes` und `videoMaxBytes`.
- `0025` ist rein ergänzend (an `0024` gekettet).

### Plugins (Migrationen `0052` bis `0054`, ADR 0004)

- Vertrag (Manifest, Brücke, Endpunkte, Grenzwerte): `docs/plugins/referenz/`, Entscheidungen in ADR 0004. Code und
  Vertrag gemeinsam ändern. Schemas nie von Hand: `scripts/plugin-schema.sh`, die CI vergleicht beide Kopien.
- `docs/plugins/`: Erzeugtes schreibt `scripts/plugin-docs.sh`; vor dem Commit `--check` (auch Links), für reine Doku läuft keine
  CI. Was dort „noch nicht verfügbar“ heißt, beim Verdrahten in `plugins/reference.py` und im Text streichen.
- Ein Plugin ist fremder Code. Seine Seite läuft im Rahmen ohne Ursprung; die Kopfzeilen stehen nur in
  `server/clubforge/plugins/headers.v1.json`. Sitzungs-Cookies liest allein `auth.session_cookie`, das fremde Rahmen ablehnt.
- Neue Endpunkte für Seiten nehmen `CurrentPluginUser` und `plugin_tx`, nie `CurrentPrincipal`. Neue Methoden der Brücke stehen in
  `packages/plugin-sdk/src/protocol.ts` (Schema, Recht) und in den Beispielen unter `fixtures/`.
- Ohne Zustimmung erfährt eine Seite nicht, wer die Person ist: keine Kennung, `mine` und `author` sind `null`. Neue Antworten
  darauf prüfen, auch Fehlercodes. Kennungen vergibt nur `cf_plugin_subject`, nach außen geht nie eine Mitglieds-ID.
- Wer lesen und schreiben darf, steht dreifach: `authz.Visibility.plugin_may`, `cf_plugin_may` und die Streams (`test_contract.py`).
  Gesperrte (`app_blocked_at`) und gelöschte App-Konten (`app_deletion_at`) gelten überall als niemand, die Zustimmung ruht.
- Jede Frage, die ein Plugin auslöst, geht über `AskDialog`: Der Schutz gegen erschlichenes Ja liegt in
  `packages/plugin-host/src/guard.ts`. Änderungen daran in drei Browsern prüfen: `e2e/plugin-sandbox/run.sh` (ohne Stack) und
  `playwright test -c plugin-browser.config.ts` (echter Dialog).
- Neue Tabellen eines Plugins hängen mit `ON DELETE CASCADE` an `plugin`, sonst überleben sie das Entfernen
  (`cf_plugin_remove`). Personenbezogenes gehört in Export und Anonymisierung (`lifecycle.py`).
- Einträge im Menü und feste Karten kommen aus `slots` (`cf_plugin_entries`); der Admin blendet sie je Plugin aus (`show_entries`). Feste
  Karten und Karten ohne Knopf und Person stehen nur unter „Verein“, nie auf „Heute“.
- Apps öffnen Plugin-Seiten im Browser des Geräts: `POST …/open` stellt einen Einmal-Code aus (`login_ticket`, zwei Minuten),
  `/plugins/open` tauscht ihn über `POST …/session`. Die Sitzung gilt nur für dieses Plugin, nie für clubforge selbst.
- Benachrichtigungen (Migration `0066`): Eine Seite verschickt nur Vorlagen aus `notices`, freien Text nur ein Dienst. Grenzen für
  Datensätze (`limits`, `0067`) prüft `cf_plugin_limit` unter Sperre, nie die Seite.
- `events.list` mit `club: true` (`events:read:club`, `0069`) umgeht die RLS der Person; `cf_plugin_reads_club` verlangt deshalb eine
  Freigabe, die nicht für alle gilt.
- Nachrichten eines Plugins (Migration `0086`, `plugins/chat.py`) haben `author_id = NULL` und `source_name`: Vergleiche mit der Person immer
  `IS DISTINCT FROM`, Namen per `LEFT JOIN` und `coalesce`. Geschrieben wird nur über `cf_plugin_message_add`, nur in Kanäle
  freigegebener, nicht privater Gruppen; lesen darf ein Plugin allein, was es anspricht. `BotMentioned` trägt nur IDs.
- Dienste neben clubforge (`deploy/plugin.sh`) richtet nur der Betrieb auf dem Server ein, nie die Verwaltung. Ihr Netz ist
  `internal`; Caddy (`deploy/caddy/dienste.caddy`) lässt von dort nur die Schnittstelle für Dienste durch, nach außen führt nur `plugins/egress.py`.
- Betreuer (Migration `0118`, Ziele `plugin_manage` und `plugins_manage` in `access_grant`): In `plugins/admin.py` öffnet `_open` nur für
  Vereins-Admins, `_open_managed` auch für Betreuer. Neue Endpunkte und Felder sind Sache der Vereins-Admins, solange sie nicht ausdrücklich in
  `_open_managed` bzw. `MANAGER_FIELDS` stehen. Neue Spalten in `plugin`, über die ein Vereins-Admin entscheidet, gehören in `cf_trg_plugin_guard`
  und als Fall in `test_plugin_managers.py`. `plugin.disabled_by_admin` hält fest, dass ein Vereins-Admin abgeschaltet hat: Wer `status` schreibt,
  setzt es mit (`change`), Betreuer ändern es nie.
- Neue Commands, Routen und Fehlercodes in `diag-events.ts` eintragen.

### Zugriff für Programme (Migration `0057`, `server/clubforge/personal/`)

- Ein persönlicher Key (`cfk_…`) gilt nur unter `/api/v1/personal` und `/mcp`: Routen dort nehmen `CurrentPersonal`, nie
  `CurrentPrincipal`. Rechte sind Key ∩ Freigabe (`access_grant`, Ziel `personal:<recht>`) ∩ Modul `personal_api`, bei jeder
  Anfrage; `cf_personal_login` rechnet sie aus. Neue Routen ohne Anmeldung kommen in `PUBLIC` in `test_personal_keys.py`.
- `/mcp` (`mcp.py`) spricht über das SDK `mcp` beide Fassungen des Protokolls ohne Sitzung. Vor dem Protokoll prüft es `Origin`,
  Key, Modul, `personal_api.mcp` und Rechte; Werkzeuge entstehen aus `OPERATIONS` und laufen nur über `execute`. Ein `Problem`
  daraus wird zum Werkzeug-Ergebnis mit `isError`, keine Werkzeug-Logik in `mcp.py`. Hinweise wie `destructiveHint` stehen an der `Operation`.
- Neue Funktion: Eintrag in `OPERATIONS` (`operations.py`), dann `scripts/api-docs.sh` (Tabellen in `docs/api` und `docs/mcp`);
  Beispiele neu aufnehmen: Kopf von `server/tests/test_api_examples.py`.
  Lesen läuft unter RLS **und** durch `EVENT_PUBLIC`/`NEWS_PUBLIC`: Privates steht in keiner Antwort, privat und unbekannt
  antworten gleich. Texte von Mitgliedern nur unter `content`, Namen anderer nur mit dem Recht `people`.
- Aufrufer (REST und MCP) kennen nur `OPERATIONS` und `execute`: Recht, Modul, Vorschau, Grenze und Doppelungen stecken
  darin. Schreiben heißt: `run` baut ein `Command` (`changes.py`) und ändert selbst nichts, `result` formt das Ergebnis.
  Betrifft es andere, braucht es eine `preview` und `confirm` in der Eingabe; was die Vorschau überholt, gehört in
  `Command.state`. Die Probe ist `commands.dry_run` (Savepoint, zurückgerollt): Handler dürfen deshalb nichts außerhalb der
  Transaktion tun. `personal_change.id` ist Idempotency-Key und ID von Neuem; Inhalte stehen dort nie.
- `commands.run(…, via=…)` schreibt die Herkunft in jedes Ereignis (`payload.via`) und einen Eintrag `personal.change` ins
  Audit-Log. Commands, die Stammdaten als Ganzes ersetzen (`event.update`, `commitment.set`), bekommen alle übrigen Werte
  unverändert mit (`rsvp_deadline_min` nie als null: das hieße Vereinsstandard).
- Anmeldeseite für Assistenten (`oauth.py`, Migration `0062`, E2E 61): `authorize` und `token` liegen unter `/api/v1/oauth`,
  damit auch ein älterer Service Worker sie durchlässt; die Beschreibungen unter `/.well-known` leitet Caddy an die API (alle drei Caddyfiles).
  Der Zugang ist die `oauth_connection` (`credential_id`, Grenze je Minute), nicht das Token. Token zählen nur in
  `current_assistant` an `/mcp`, nie in `current_personal`; die Tabelle `oauth_token` erreicht die API nur über `cf_oauth_*`.
  Fehler an `client_id` oder `redirect_uri` sind eine eigene Seite (`Refused`), erst danach geht ein Fehler an den Assistenten.
  Was sich zwischen Zustimmung und Anfrage ändern kann (Schalter, Liste der Server, Freigabe, Person), wird bei jeder Anfrage
  und jedem Erneuern erneut geprüft. Angaben des Assistenten nur über `load_client` (`netguard`), nach `_check_allowed`.
- Zustimmen verlangt `auth.fresh_login`, beim Öffnen und beim Bestätigen. Die Anfrage wartet dabei im Cookie `__Host-cf_oauth` und wird
  danach von vorn geprüft; die App (`ui/server-page.tsx`) erfährt vom Server, ob die Anmeldung reicht, nie aus der Adresse.
- Modul und MCP-Schalter pausieren Verbindungen. Eine kürzere Liste (`assistants`) oder `local_assistants` aus beendet sie endgültig
  (`club_config.end_unlisted`, Audit `assistant.end_unlisted`); wer eine Verbindung oder einen Code anlegt, ruft vorher `_still_allowed` auf.
- Erneuerungstoken gelten einmal; die einzige Ausnahme (30 Sekunden, Nachfolger unbenutzt) steht in `cf_oauth_refresh`. Wer einen Code
  anlegt, ruft vorher `auth.hold_account` auf. Sperren immer in der Reihenfolge aus dem Kopf von `0062`: Liste, Person, `member`, `session`,
  Codes, Verbindungen, Token. Ob Server und Rückleitung zugelassen sind, sagen nur `_check_allowed` und (zum Beenden) `cf_oauth_listed`.
- Wer Keys einer Person beendet, beendet auch ihre Verbindungen (`cf_trg_member_end_keys`, `cf_oauth_end`).
- Welche Termine auf Antwort warten, steht zweimal (`UNANSWERED`, `packages/core/src/open-answers.ts`); beide prüfen
  `server/tests/data/open_answers.json`.

### Verlauf der Einstellungen (Migration `0119`)

- `config_history.py`: Der Worker (Faden `config-history`) hält nachts ab 3 Uhr Ortszeit alle Einstellungen als eine Zeile in `config_snapshot`
  fest, nur bei Änderung. „Jetzt festhalten“ setzt `config_backup.requested_at`; die API sieht unter RLS nicht alles und schreibt nie selbst.
- Neue Tabelle oder Spalte: `test_config_history.py` verlangt eine Entscheidung, entweder in `SECTIONS` oder in
  `tests/config_history_tables.py`. Personen nur als ID, private Gruppen ohne Namen, Geheimnisse nur über `_mark` (gesetzt und Prüfmarke).
  `Section.logged` nur setzen, wenn wirklich jede Änderung im Audit-Log steht; daran hängt „ohne Eintrag im Protokoll“.
- Zurücknehmen (`_apply`) geht nur über vorhandene Command-Handler und nur mit dem `confirm` der Vorschau (HMAC über Person, Änderung, Stand
  jetzt und Ziel; sonst 409 `stale`). Anmeldung und Geheimnisse nie.
- Die Kopie verschlüsselt das Programm `age` (Debian-Paket im Image), nur für öffentliche X25519-Schlüssel. `drive.Drive.add` legt immer eine neue
  Datei an. Die S3-Zugangsdaten (`BACKUP_S3_*`) hat nur der Worker, die API kennt bloß `CF_BACKUP_S3`.
- Neue Felder brauchen eine Beschriftung unter `admin.history.field` (oder `admin.audit.field`), neue Abschnitte unter `admin.history.section`.

### Google Drive (Migrationen `0116`, `0117`)

- Modul `drive`, standardmäßig aus. Das Google-Konto des Vereins verbindet `google_account.py` (auch für Meet), `drive.py` spricht mit Google,
  `documents.py` legt Pläne aus Plugins als PDF ab (`document_pdf.py`), `group_files.py` zeigt einer Gruppe ihren Ordner. Google wird nie
  innerhalb einer Datenbank-Transaktion gefragt.
- clubforge ändert keine Freigaben. Was eine Gruppe sieht, hängt am Ordner: `Tree.climb` weist für jede Datei nach, dass sie darin liegt, und
  lehnt Ordner mit eingeschränktem Zugriff ab. Nie einer Datei-Kennung aus der Anfrage vertrauen.
- Der Zugang (`drive_account`) kommt für Mitglieder nur über `cf_group_drive` (DEFINER, prüft die Mitgliedschaft). Tests nutzen den Google-Ersatz
  aus `test_documents.py`, nie das echte Google.

### Datenschutz (Migration `0027`)

- Lebenszyklus im Worker (`lifecycle.py`, Faden `privacy`): Export sofort, Anonymisierung und Aufbewahrung stündlich.
  `deactivated_at` folgt per Trigger dem Status. Anonymisiert wird 30 Tage danach, je Person in einer Transaktion,
  idempotent über `anonymized_at`, das Zitadel-Konto vorher (scheitert es, bleibt die Person liegen). Künftige Zusagen und
  Fahrten gehen über dieselben Funktionen wie die Commands (`ride_cancel`, `ride_leave`, `_promote_waitlist`), damit die
  Benachrichtigungen gleich bleiben. Neue Tabellen mit `member_id` in `lifecycle.OWN_ROWS` eintragen, sonst überleben
  sie die Anonymisierung; neue personenbezogene Inhalte in `build_export` aufnehmen (nur eigene Zeilen, keine fremden
  Texte). `test_privacy_tables.py` verlangt für jede Spalte mit Bezug zu `member` beides oder einen Grund.
- Fristen ohne eigenen Job gehören in `lifecycle.retention`; das Verzeichnis steht in `docs/betrieb/datenschutz.md`.
- `deletion_request` liest die Person selbst und Vereins-Admins, `export_job` nur die Person selbst; beides nicht im Sync.
  Der Download-Link ist mit `CF_SECRET_KEY` signiert, den Inhalt gibt `cf_export_file` (SECURITY DEFINER) heraus.
- `/privacy` und `/delete-account` rendert die API (Jinja, `templates/datenschutz*.html`, `konto-loeschen*.html`);
  Caddy leitet sie in allen drei Caddyfiles an die API.
- App-Konto selbst löschen (Migration `0050`, `app_account.py`): `member.app_deletion_at` ist die Bedenkzeit, nie
  `member.status`. Sie wirkt wie die App-Sperre: Wer eine Stelle ergänzt, die `app_blocked_at` prüft, prüft auch
  `app_deletion_at` (`me_ok`, `_precheck`, `_context`, Kalender-Abo, `listed`). Anmelden geht, aber `auth.current` lehnt
  die Sitzung ab; `current_any` nur für die Positivliste in `test_app_account.py`. Zusagen und Fahrten sagt der Worker ab
  (`lifecycle.cancel_deleted`). Nach der Anonymisierung bleibt `app_account_block` (HMAC, `account_block.py`), den nur
  `member_sync.plan` auswertet: im Zweifel niemanden anlegen, Verfall erst, wenn die Person 30 Tage in der Quelle fehlt.
  Auch Gesperrte melden sich an, `auth.current` lehnt sie ab (`Principal.app_blocked`).
- Tests anonymisieren nur eigens angelegte Personen (`test_privacy.make_member`), nie die Testpersonen.

### Diagnose und „Fehler melden“ (Migration `0060`)

- Protokoll der App (`packages/core/src/diag-log.ts`): nur `diag.log(<code>, {…})` mit Codes und Feldern aus
  `diag-events.ts`. Jedes Feld hat eine Positivliste oder ist eine begrenzte Zahl; Unbekanntes wird `other`. Nie
  `error.message`, Hosts, IDs oder freie Texte, auch nicht über neue Feldarten. Neue Route, neuer Command oder neuer
  `Problem`-Code: Eintrag in `ROUTES`, `COMMANDS`, `ERROR_CODES` (Test bzw. `satisfies` meldet Fehlendes). `console` im
  Client ist nur für die Entwicklung, die Desktop-Hülle bekommt nichts mehr davon.
- Das Protokoll gehört Verein und Mitglied (`diag.setOwner` in `session.tsx`): Jeder Wechsel, auch eine beendete Sitzung,
  löscht Einträge, Absturz und ausführlichen Modus. Neue Wege in eine oder aus einer Sitzung rufen es zuerst auf.
- Bericht (`problem-report.ts`): Anzeige (`reportRows`) und Nutzlast sind dasselbe Objekt. Ein neues Feld braucht eine
  Beschriftung (`diag.field.…`) und einen Platz im Modell `ReportData` (`server/clubforge/diagnose.py`); unbekannte Felder
  einer neueren App lässt der Server fallen. Senden über REST, nie als Command: Die Warteschlange kann der Fehler sein.
- Ein Bericht trägt `member_id` (wessen Protokoll); weicht sie von der Sitzung ab, antwortet der Server
  `409 report_wrong_member`, die App verwirft Protokoll und Bericht und übernimmt die neue Sitzung.
- „Für GitHub kopieren“ nimmt nur Werte aus den Positivlisten (`FIXED` in `problem-report.ts`), nie die Beschreibung; ein
  neues Textfeld fehlt dort, bis es eine Regel hat.
- `session.app_version`/`platform`/`os_major` prüft `auth.client_info`; Unpassendes zählt als nicht angegeben und darf eine
  Anmeldung nie scheitern lassen. `GET /api/v1/admin/system` liefert nur Zahlen, unter 5 `null`,
  sonst auf Fünferstufen abgerundet; Summen addieren die abgerundeten Zeilen. Aus Summen und Aufteilungen darf sich keine
  verdeckte errechnen lassen (`diagnose._usage`).
- Glocke und Mail zum Bericht nennen keinen Namen: Zustellungen an andere überleben die Anonymisierung.

### Rechte stehen an drei Stellen

Wer sehen darf, was, ist dreifach umgesetzt und muss **immer gemeinsam** geändert werden:

1. `server/clubforge/authz.py`: Python-Referenzmodell (`Visibility`)
2. RLS-Funktionen und -Policies in den Alembic-Migrationen (`cf_visible_*`, `cf_my_*`; siehe `0002`)
3. `deploy/powersync/sync-config.yaml`: Sync Streams

`server/tests/test_contract.py` vergleicht für eine Stichprobe von Mitgliedern Referenzmodell, RLS, Sync und
Suche. Ändert sich eine Regel, müssen alle drei Stellen und ggf. der Test angepasst werden, sonst schlägt er fehl.
Den Test nie abschwächen, nur damit er grün wird.

Schreiben in Commands läuft als `cf_api` unter RLS. Kein `INSERT … ON CONFLICT` und kein `RETURNING` auf
Zeilen, die für die handelnde Person erst nach dem Schreiben sichtbar werden (z. B. `event_rudel` eines gerade
angelegten Events): Postgres prüft dabei auch die SELECT-Policy. Muster: vorhandene Zeilen lesen, fehlende
einfügen (`_set_links` in `server/clubforge/events.py`).

Was alle Zusagen eines Termins zählt (Belegung, Warteliste, Nachrücken), sieht unter RLS bei „Teilnehmerliste nur für
Verantwortliche“ nur die eigene Zusage. Dafür gibt es `cf_occurrence_counts` und `cf_promote_waitlist` (SECURITY DEFINER,
Migration `0020`); nie selbst über `commitment` zählen. Vereinsweite Tabellen, die nur Admins schreiben (Wartungsfenster,
Systemhinweise), prüfen das in der Policy mit `cf_is_club_admin()` und im Command mit `authz.db_is_club_admin`.

Zusagebeginn (Migration `0073`): Die Regel steht am Event (`rsvp_open_min` oder `rsvp_open_days` + `rsvp_open_time` in Ortszeit),
der Zeitpunkt `occurrence.rsvp_opens_at` nur über Trigger; App und `commitment.set` vergleichen denselben Wert. Fehlt
`rsvp_opens` in einem Command, bleibt die Regel, `null` entfernt sie. `cf_wall_time` rechnet wie `recurrence.to_utc`.

Termine von Diensten (`events:write`, `service_events.py`, Migration `0074`): derselbe Kern wie für Personen (`apply_fields`,
`change_occurrence`, `set_cancelled`, `set_responsibles` in `events.py`; Handelnder `None`), aber eigene Policies
`…_service_…`, nie `cf_visible_event_ids` erweitern: Ein Dienst sieht keine Zusagen. Ob an einem Termin etwas hängt, sagt deshalb
immer `cf_occurrence_has_deps`, sonst löschte der Abgleich beantwortete Termine. Neues Feld am Event: Trigger `cf_trg_event_hand`
(„Hand gewinnt“), `events._split_source`, `SharedFields` und die Beschriftung `calendar.sourceField` gemeinsam erweitern.
`event_source`, `hand` und `removed_dates` gehen nie in den Sync, nur `source_name`. Verantwortliche meldet der Worker gebündelt
(`responsible_pending`, `service_events.bundle_once`). Wer ein Dienstkonto löscht, ruft vorher `service_events.let_go`.

### Zielgruppen-Spalten (`aud_*`)

- `aud_club`, `aud_rudel`, `aud_members`, `aud_always` auf `event`, `occurrence`, `occurrence_stats` und
  `commitment` pflegen Trigger (Migration `0003`). `in_window` pflegt der Worker. Nie von Hand schreiben.
- `aud_*` darf **nie** auf ein Gerät gelangen: Sie verraten z. B. die Teilnehmerliste. Deshalb listen die
  Streams für diese Tabellen die Spalten explizit auf; kein `SELECT *` auf Tabellen mit `aud_*`. Das lokale
  Schema in `packages/core/src/schema.ts` enthält diese Spalten ebenfalls nicht.
- Neue synchronisierte Tabelle: Stream in `sync-config.yaml`, Tabelle in `SYNC_TABLES` (Migration),
  lokales Schema in `schema.ts`, Eintrag in `TABLES` in `authz.py` und in den Contract-Test.
- Streams so zuschneiden, dass Buckets pro Rudel/Person entstehen, nicht pro Termin (PowerSync-Limit, siehe
  Docstring von Migration `0003`).
- Unterhaltungen (Migration `0007`): `message` und `message_reaction` tragen den Schlüssel ihrer Unterhaltung per
  Trigger – `rudel_id` (Kanal/Thema, Bucket pro Rudel), `participant_ids` (DM, Bucket pro Person) oder `aud_*` (Event-Chat,
  wie der Termin). Nie über `conversation_id IN (SELECT …)` filtern: das wäre ein Bucket pro Unterhaltung.
- Mitfahrten (Migration `0014`, Review `0019`): Eigene Fahrten und Mitfahrten halten den Termin sichtbar wie eine Zusage
  (`cf_visible_occurrence_ids`, `aud_always`). `cf_refresh_occurrence_audience` setzt die Zielgruppe von `ride` (wie der
  Termin) und `ride_passenger` (wie Zusagen, dazu die Person, die fährt; die eigene Zeile über den Stream `me`). Die
  Belegung zählt `ride.taken` (Trigger), weil Mitfahrende bei eingeschränkter Teilnehmerliste nicht auf jedem Gerät sind.
  Die Ride-Commands sperren erst den Termin, dann die Fahrt: Ihre Trigger schreiben die Zielgruppe des Termins neu, eine
  andere Reihenfolge verklemmt sich mit Zusagen. Fahrt-Chats
  (`conversation.kind = 'ride'`) tragen `participant_ids` zweifach: an der Unterhaltung alle, die je dabei waren (wächst
  nur, für den Bucket pro Person), an jeder Nachricht die Fahrenden zum Zeitpunkt des Schreibens (`cf_ride_people`,
  Trigger `cf_trg_message_scope`); die RLS von `message` prüft die Zeile. Wer aussteigt, behält so die alten Nachrichten,
  sieht aber keine neuen. Plätze prüft der Constraint-Trigger `cf_check_ride_seats`, `ride.join` sperrt die Fahrt mit
  `FOR UPDATE`. Absage und Rücknahme des Termins setzt der Worker-Consumer `rides` (`rides.consume`) um.
- Umfragen (Migration `0015`): Eine Umfrage **ist eine Nachricht** (`poll.id = message.id`, Frage = `message.body`), damit sie
  in jeder Unterhaltungsart erscheint, gelesen, gesucht und mit der Nachricht gelöscht wird. `poll`, `poll_option`, `poll_vote`
  und `poll_result` tragen den Bucket-Schlüssel per Trigger wie `message_reaction`. `revealed` auf Stimmen und Zahlen
  (nicht „nach Ende“ oder beendet) entscheidet, was an andere geht; anonyme Stimmen gehen nur an die Person selbst (`me`).
  Die Frist beendet der Worker (`closed_at`), weil Streams kein now() kennen. Zahlen nur über `cf_poll_recount`
  (SECURITY DEFINER, im Command): die API sieht anonyme Stimmen anderer nicht. **„Nach eigener Stimme“ setzt nur die App
  durch** (PowerSync filtert nicht pro Person und Umfrage); die Daten liegen schon auf dem Gerät. Im Fahrt-Chat übernehmen
  die Umfrage-Tabellen `participant_ids` von ihrer Nachricht (Trigger `message_poll`), die RLS prüft sie wie bei `message`;
  wer ausgestiegen ist, stimmt nicht mehr ab, beendet nicht und legt keinen Termin an. Bekannt und hingenommen: Wer
  ausgestiegen ist, bekommt bei Umfragen aus seiner Zeit weiter neue Zahlen (`poll_result` trägt die Beteiligten der
  Nachricht), wie neue Reaktionen auf alte Nachrichten (`message_reaction`). Erinnerungen gehen nur an Personen, die die
  Umfrage sehen. `poll.vote` sperrt die Umfrage (`FOR UPDATE`), damit gleichzeitige Stimmen und Beenden richtig zählen.
- Geheime Wahl (Migration `0082`, `poll.secret`): Person und Wahl stehen nie zusammen, auch nicht in Log, Ereignis, Antwort oder
  Warteschlange. `poll_ballot` sagt nur, wer abgestimmt hat (ohne Zeit), `poll_tally` hält Summen und ist für keine Rolle lesbar;
  beides schreibt nur `cf_poll_cast`. Wer nach „hat abgestimmt“ fragt, liest `poll_vote` **und** `poll_ballot`.
- Gruppen-DMs (Migration `0044`): Jede Nachricht trägt die Beteiligten beim Schreiben (wie im Fahrt-Chat). Wer verlässt,
  verliert alle Nachrichten der DM auf dem Gerät; wer hinzukommt, sieht die bisherigen nur mit der Vereinseinstellung
  `chats.dm_history_for_new` (Standard aus, `cf_dm_history_for_new`). Sie wirkt beim Hinzufügen, nicht rückwirkend.
  Reaktionen folgen ihrer Nachricht, Umfragen und Anhänge über die Trigger der Nachricht.
- Moderation (Migration `0021`): `report` geht nur an die meldende Person (Stream `me`, ohne Entscheidungsdetails und
  ohne `snapshot`); Warteschlange und Prüfansicht laufen über REST (`moderation.py`). Prüfende sehen gemeldete Inhalte, die
  sie sonst nicht sehen dürfen, **nur** über die DEFINER-Funktionen `cf_reported_message`/`cf_moderate_*`, die `cf_reviews`
  selbst prüfen; RLS auf `message` bleibt unverändert. Frühere Fassungen bearbeiteter Nachrichten (`message_edit`, `0039`) schreibt
  ein Trigger, lesen nur Prüfende über `cf_reported_message_edits`. Meldeziele: `message` (auch Umfragen und Kommentare zu
  Neuigkeiten), `member_profile`, `news_post` (Entfernen = zurückziehen und leeren, `cf_moderate_news`), `attachment`.
  Neues Meldeziel: Eintrag in `moderation.TARGETS` plus Zeile in `report_target_type`. Schreiben prüft
  `conduct.check_can_write` (Schreibsperre, Verhaltensregeln) in `chats._check_can_post`; gibt es `club_rules`, braucht jede schreibende Person eine `rules_acceptance` der aktuellen
  Version (Seed bestätigt für alle, Tests mit neuen Mitgliedern legen sie selbst an). Protokoll: `audit.write` (nur über
  `cf_audit`). App-Sperre: `member.app_blocked_at`/`app_blocked_reason`, nie `member.status` (den pflegt die
  Mitgliederquelle); setzen und aufheben nur über `cf_set_app_access(member, blocked, reason)`. Geprüft in `auth.py`
  (Anmeldung, Sitzung, Token), im Kalender-Abo und im Sync: **jede** Stream-Abfrage endet auf `auth.user_id() IN me_ok`
  (test_contract.py prüft das). Push und Mail verwirft `delivery._precheck` (Grund `app_blocked`), außer der Mail über
  die Sperre selbst (`moderation_action` mit `APP_BLOCKED_TAG`).
- Prüfzustand für Bilder und Videos (Migrationen `0061`, `0063`): `attachment.review_state` setzen nur Trigger und `cf_decide_image`. Die RLS
  blendet `reported`/`pending` aus, der Sync schickt dafür Platzhalter ohne Dateiangaben (`authz.attachment` gegen
  `authz.attachment_synced`, `HELD_COLUMNS`). Freigabe: `moderation.image_approval`. Meldungen zählen nur mit
  `report.decidable` (Worker `refresh_decidable`); ob ein Bild ausgeblendet ist, entscheidet allein `cf_image_reported`.
  Die hochladende Person bekommt nur `pending` angezeigt, nie eine Meldung. Linkvorschauen gemeldeter Nachrichten tragen
  `held` (Trigger `message_link_preview_held`). Platzhalter von Videos tragen dazu `HELD_VIDEO_COLUMNS`, freigeben
  lassen sie sich erst nach dem Umwandeln; gescheiterte nimmt `attachment_video_review` aus der Prüfliste.
- Neue Freitextfelder, die andere sehen, rufen im Command `wordfilter.check` auf.
- Profil (Migration `0009`): `member_profile_field` und `consent_log` gehen nur an die Person selbst (Stream `me`). Andere
  sehen Projektionen, die Trigger pflegen: `sync_member_public` (ein Bucket für alle, nur Felder mit Freigabe `members`)
  und `sync_member_rudel_field` (`rudel_id` auf der Zeile, im Bucket des Rudels). „Meine Rudel“ zählt „Alle Mitglieder“
  und archivierte Rudel nicht. Profilspalten nie per `SELECT *` oder über die Rohtabelle an andere ausliefern.
- Adresse (Migration `0102`): `address` steht in `OPT_IN_FIELDS` und geht nur an andere, wenn `profile.fields` sie nennt (`cf_address_offered`,
  `authz.address_offered`). `member_profile_field.origin = 'source'` schreibt nur `member_sync.sync_field` (Worker), neu immer mit „niemand“; ein Trigger
  an `member_source` löscht übernommene beim Abschalten, das Feld abzuwählen verbirgt nur (ältere Apps lassen `address` beim Speichern weg). Nie in Bericht, Ereignis, Audit-Log, Log oder Integrations-API.
- Gäste (Migration `0020`): `commitment_guest` übernimmt `aud_*` und `in_window` per Trigger von der Zusage und liegt in
  denselben Buckets; die Gäste anderer kommen nur mit sichtbarer Teilnehmerliste, die eigenen über den Stream `me`.
  `commitment.set` ersetzt die Gäste als Ganzes; sie zählen in `occurrence_stats.guests` zum Limit.
- Lesebestätigung (Migration `0092`, `receipts.py`): nur auf Abruf, nie im Sync. Wer gelesen hat, sagt allein
  `cf_message_readers` (beide Schalter, Startzeitpunkt, Blockaden); Leserkreis und Namen kommen unter RLS aus
  `poll_results.READERS`. Alle anderen sind eine Zahl, deren Gründe die Antwort nie nennt.
- Live-Standort (Migration `0093`, Modul `live_location`, `live_location.py`): REST ohne Sync und ohne Command, eine
  UNLOGGED Zeile je Person und Chat. Koordinaten nie in URL, Log, Audit, Ereignis oder Fehlertext
  (`test_the_point_is_nowhere_else`). Fremde Punkte gibt nur `cf_live_points` heraus.
- Anwesenheit (Migration `0051`, Modul `attendance`, `attendance.py`): `aud_members` auf `attendance` sind **nur**
  Verantwortliche und aktive Vereins-Admins, die den Termin selbst sehen (Stream `events_personal`), die eigene Zeile
  kommt über `me`; nie über die Zielgruppe des Termins ausliefern, auch keine Zahl. Eigene Trigger
  (`cf_refresh_attendance`) ziehen nach, wenn sich Verantwortliche, Admin-Recht, Event oder Fenster ändern. Sie
  sperren erst den Termin (Admin-Recht und Gruppenbeitritt: `cf_lock_attendance`, viele Termine und Advisory-Lock),
  sonst übersehen sie ein offenes Abhaken oder einen gleichzeitigen Rechtewechsel. Einträge löschen nur
  `attendance.freeze` (Frist, Anonymisierung) und der Trigger `event_attendance` (Event gelöscht); beide schreiben die
  Zahl nach `attendance_total`, das nicht in den Sync darf. `marked_at` kommt vom Gerät und wird begrenzt
  (`_check_window`); der spätere gewinnt, auch gegen eine Rücknahme (`attendance_withdrawn`, nur Server, bis 21 Tage
  nach dem Ende). Fenster und Absage gelten nur für neue Einträge, vorhandene bleiben berichtigbar (Art. 16). Ein
  Einzeltermin mit Anwesenheit wird abgesagt statt gelöscht.
- Integrationen (Migration `0026`, `integrations.py`, `webhooks.py`): eigene Sub-App unter `/api/v1/integration` mit
  Dienstkonto-Tokens (nur SHA-256 gespeichert, Rate-Limit in `cf_integration_login`), Kontext `app.integration_id` statt
  `app.member_id`; gelesen wird nur über DEFINER-Funktionen (`cf_integration_occurrences`/`_members`), die Recht und
  Rudel-Beschränkung prüfen. Tokens und Webhook-Geheimnisse entstehen über REST (`/api/v1/admin/integrations`), nie als
  Command (`command_log` speichert Ergebnisse). `extension_record` übernimmt `aud_*`/`in_window` per Trigger vom Besitzer
  (Verein, Rudel, Termin, Einzeltermin, Person) und liegt in den Termin-Streams; Mitglieder schreiben nie (RLS), nur
  Dienstkonten mit `ext:write:<ns>`. Anzeige-Bausteine `ui.*` haben ein festes Schema (Pydantic auf dem Server,
  `packages/core/src/extensions.ts` in der App). Webhooks: Consumer `webhooks` legt nur Aufträge an, der Thread
  `webhook_loop` im Worker stellt zu; SSRF-Schutz löst selbst auf und verbindet zur geprüften IP (`netguard.py`),
  keine Weiterleitungen. Neuer Katalog-Eintrag: Builder in `webhooks.CATALOG`, der nur IDs und Zustände liefert und
  Sichtbarkeit sowie Rudel-Beschränkung prüft. Tests stellen Webhooks im Testprozess zu (`extra_hosts`), nie über den Worker.
  Modul `integrations` ist standardmäßig aus (`club_config.DEFAULT_OFF`, in core `DEFAULT_OFF`): `module_on` sperrt API
  und Verwaltung (404), Consumer und Webhook-Faden; `ext.action` steht in `MODULE_COMMANDS`. Tests schalten es in
  `test_integrations.py` selbst ein, die Seeds `integrations` und `e2e` ebenso.
- Linkvorschau (`link_preview.py`, Migration `0048`, Modul `link_previews`, standardmäßig an): Der Consumer legt nur
  `link_preview_job` an, eigene Fäden im Worker holen die Seite (nie in einer Transaktion) und schreiben
  `message.link_preview`. Alles, was der Server an fremde Adressen schickt oder dort holt, geht über `netguard.py`; wer
  Weiterleitungen folgt, prüft jedes Ziel erneut. Das Bild ist eine Zeile in `file` (`purpose = 'link_preview'`) ohne
  `attachment`; Abruf über die Nachricht (`/messages/{id}/link-preview/url`), Aufräumen per Trigger. Die Karte zeigt die
  Domain des Links, nie die nach Weiterleitungen. Links erkennen App und Server gleich (`splitLinks`, `bare_urls`).
  Testziele nur über `CF_LINK_PREVIEW_EXTRA_HOSTS` (nie in Produktion): `test_link_preview.py` holt im Testprozess, E2E 12
  braucht `api:8000` am Worker (`.github/ci/compose.ci.yaml`).
- Erste Anmeldung (Migration `0047`): `member.first_login_at` setzt nur `cf_note_login` in `auth.create_session`.
  `member.listed` (aktiv und angemeldet oder `members.hidden_until_login` aus) pflegen Trigger, auch beim Ändern der
  Einstellung; `rudel_membership.member_listed` ist die Kopie für Streams, Policy und `member_count`. Wer andere
  auswählt (DM, Gruppe, Verantwortliche, Eingeladene, Zusage für andere), prüft `listed`, nicht `status`. Die
  Projektionen folgen `listed`; der Seed setzt `first_login_at` für alle.
- Onboarding (Migration `0029`): `member_setting.onboarded_at` (einmalig, `onboarding.done` behält den ersten Zeitpunkt).
  `OnboardingGate` auf „Heute“ und im Kalender leitet erst nach dem ersten Sync nach `/welcome`. Seed und Migration setzen
  es für bestehende Personen; Tests und E2E mit neuen Mitgliedern landen sonst in der Einführung.
- Startseite „Heute“ (`/`, `src/ui/home`) und „Verein“ (`/club`, `src/ui/club-page.tsx`): Blöcke und Reihenfolge stehen im
  Register `home-blocks.ts` (core), nicht im Bildschirm. Der Kalender liegt unter `/calendar`; interne Links, die ihn meinen,
  nennen diese Adresse. Wer eine Antwort schuldet, entscheidet `openAnswers` (core, Uhr als Parameter); der Kalenderfilter „Ohne
  Antwort“ nutzt nur `canAnswer`. Eine Antwort auf „Heute“ steht erst acht Sekunden in der lokalen Tabelle `pending_answer`
  (nie im Sync), dann macht `AnswerKeeper` daraus `commitment.set`: Der Server kennt keinen Weg zurück zu „keine Antwort“.
  Verborgen, geschlossen, abgemeldet oder Verein gewechselt: sofort (`sendHeld`, `settleAnswers`), mit festem Idempotency-Key.
  E2E: `openApp` endet im Kalender, `gotoHome` und `viaClub` führen zu „Heute“ bzw. Gruppen, Mitgliedern und Verwaltung.
- Personenwechsel im selben Browser (SPEC-v2 § 2.5): Die lokale Datenbank gehört einer Person, das Cookie vielleicht einer
  anderen. Gesendet wird erst, wenn die Sitzung sie bestätigt (`confirmed` in `session.tsx`); das Web nennt sie dem Server mit
  jedem angemeldeten Aufruf (`X-CF-Member`, geprüft in `auth.current_any`, `409 wrong_member`, ein Command bleibt liegen; nur
  `/auth/token` prüft nicht), App und Desktop vergleichen selbst (`ownHeaders`). Wer aus lokalen Daten sendet, ruft `auth.headers(me)`, nie ohne Person.
- Suche und Schnellsuche teilen `src/search.ts` und `foldedHit` (core): Texte blockierter Personen und selbst gemeldete
  Nachrichten bleiben dort wie im Chat zugeklappt; neue Trefferarten dort eintragen.
- Bildschirm im Vereinsheim (Migration `0081`, `screens.py`): `/screen/<token>` ohne Anmeldung. Die Daten wählt allein `cf_screen`
  (DEFINER, Prüfsumme des Links): Vereinstermine und die ausgesuchter, nicht privater Gruppen, mit `show_news` auch
  Überschriften von Neuigkeiten an den ganzen Verein, nie Personen oder Texte. Ein neues Feld dort steht
  öffentlich an der Wand; `test_screens.py` hält die Liste fest. Verwaltet nur über REST, nie als Command.
- Google-Gruppen (`google_groups.py`, Migration `0108`): eigener Faden `google-groups`, Google nie in einer Transaktion (`collect`
  lesen, `apply` prüft Konfiguration und Zuordnung erneut). `apply` und `member_sync` teilen das Advisory Lock `cf_member_sync`:
  Der Abgleich beendet nur `rudel_membership.source = 'google'`; wer die Abteilung verlässt, aber in einer von Google geführten
  Gruppe steht, wird an Google übergeben (`hand_over`), nicht gelöscht. Zuordnung der Personen nur über `cf_match_identity` wie bei
  der Anmeldung. Entfernt wird nie nach Fehler, Lücke oder über der Bremse (`too_many`). Die Anmeldung stößt nichts selbst an: Der
  Worker sieht neue `session`-Zeilen. Im Stack bleibt `google_groups_config.enabled` in Tests aus, damit der Worker nie Google
  anspricht; `test_google_groups.py` nutzt eine Wegwerf-Datenbank und einen Fake. Ziel einer Zuordnung ist seit `0111` eine Gruppe
  oder eine Vereinsrolle (`member_role.source`); die Liste der Google-Gruppen (`directory`) fragt die API live, ohne sie zu speichern.
- Google-Kalender (`gcal.py`, Migration `0029`): Tabellen `gcal_*` nur für Vereins-Admins (RLS), nicht im Sync. Der Consumer
  `gcal` stellt Einzeltermine in `gcal_queue`, `gcal_once` überträgt sie (Google-ID = Einzeltermin-ID in Hex, idempotent
  über `gcal_mapping`). Die API sieht unter RLS nicht alle Termine; Änderungen an der Konfiguration setzen deshalb
  `last_full_sync_at = NULL`, und der Worker gleicht alles neu ab. Google läuft im eigenen Faden des Workers
  (`gcal.loop`) und nie innerhalb einer Datenbank-Transaktion (`plan` lesen, senden, Ergebnis neu schreiben). Im Stack
  bleibt `gcal_config.enabled` in Tests aus, und ein Merker `purge_requested_at` nie zusammen mit einem Schlüssel, damit
  der laufende Worker nie Google anspricht; Tests nutzen einen Fake mit eigenem `Client`. Modul `gcal` ist
  standardmäßig aus (`club_config.DEFAULT_OFF`): Router mit `module_gate`, `enabled` und `Config.usable` prüfen es,
  `purge_once` nicht. `test_gcal.py` schaltet es selbst ein, der Stack-Seed nicht.

### IDs und Zeit

- Zufällige IDs sind UUIDv7 (`uuid7()`), Zeilen, die Gerät und Server unabhängig erzeugen können, haben
  **deterministische** IDs: `stableId(...)` in `packages/core/src/ids.ts` und `stable(...)` in
  `server/clubforge/ids.py`. Beide nutzen UUIDv5 mit demselben Namensraum und `/` als Trenner; ändert man eine
  Seite, muss die andere folgen. Beispiel: `stableId('commitment', occurrenceId, memberId)`.
- Zeitstempel zwischen Client und Server sind ISO-Strings mit Millisekunden und `Z`
  (`new Date().toISOString()`, `timestamp_max_precision: milliseconds` in der Sync-Konfiguration), damit sie
  lokal als Text vergleichbar bleiben. Keine Sekundenpräzision, keine Offsets.
- Termine speichern lokale Startzeit plus `tzid`; Anzeige in `Europe/Berlin` über `packages/core/src/format.ts`.
- Eine vom Client gewählte ID darf nie eine berechnete sein (`chats._own_id`: UUIDv7), sonst belegt jemand vorab die ID
  einer fremden Einzelunterhaltung. Nur wo Gerät und Server dieselbe ID errechnen, prüft der Server genau diesen Wert.
- Datum und Zahlen nur mit `Intl.DateTimeFormat`/`NumberFormat`: `RelativeTimeFormat`, `ListFormat` und andere kennt die
  Laufzeit der Apps (Hermes) nicht, dort stürzt die Ansicht ab, während im Browser alles grün ist (`native-runtime.test.ts`).
- PowerSync-Tabellen sind lokal Views: kein `INSERT OR REPLACE`, erst prüfen, dann `INSERT` oder `UPDATE`.

### Abhängigkeiten

- `pnpm-workspace.yaml` setzt `minimumReleaseAge: 10080` (7 Tage): neue Paketversionen werden erst nach
  einer Woche installiert. Nicht umgehen oder verkürzen; bei Konflikt eine ältere Version wählen.
- `onlyBuiltDependencies` ist leer: keine Postinstall-Skripte. `nodeLinker: hoisted` ist für Expo/Metro nötig.
- Python-Abhängigkeiten über `uv` (`server/pyproject.toml`, `uv.lock` mit einchecken). Basis-Images und
  Dienste in `compose.yaml` sind auf feste Versionen gepinnt; Updates bewusst und einzeln.

### Sprache und Stil

- UI-Texte auf Deutsch und Englisch über die Kataloge (`packages/core/src/i18n`, Server `clubforge/i18n.py`).
  Standard ist Deutsch. Keine fest eingebauten de/en-Sätze in Komponenten; die App übersetzt über `useI18n()`.
  Kommentare bleiben Deutsch. Fachbegriffe: Gruppe (im Code `rudel`), Termin, Zusage, Warteliste, Glocke.
- App und core: Der Katalog ist die einzige Quelle für Texte, auch für Deutsch; keine deutschen Ersatztabellen oder
  dritten `tr()`-Argumente mit deutschem Satz (Ausnahme: der rohe Schlüssel für Werte, die der Server erfindet, z. B.
  Audit-Aktionen). Was außerhalb von React einen Hinweis erzeugt (Upload, Profilprüfung, Push, Sitzung), liefert `Msg`
  (`msg(key, vars)`) bzw. wirft `MsgError`; übersetzt wird beim Anzeigen (`errorText` kennt `MsgError`). Nie einen
  deutschen Satz als Kennung zurückdeuten. Hilfen in core mit Text oder Zahlen nehmen `locale` (`fmtBytes`,
  `fmtDistance`, `fmtDuration`, `routeSummary`, `statusLabel`, `maintenanceText` …). Listen, aus denen Schlüssel
  entstehen (`REPORT_REASONS`, `*_STATUSES`, Matrix), stehen als Werte in core; `i18n/coverage.test.ts` prüft sie und alle
  festen Schlüssel aus App und core in beiden Sprachen.
- Server: Deutsch steht im Code, Englisch im Katalog (`locales/en`). Feste `Problem`-Texte und Prüftexte (`ValueError`)
  übersetzt `errors.phrase` über `locales/en/problems.json` (Schlüssel ist der deutsche Satz); Texte mit Werten laufen
  über `say("detail.<key>", "deutscher Satz {wert}", wert=…)`, mit Gruppenbegriff über `say_group` (`{one}`,
  `{^the.nom}`, `{this.dat}` …). `tests/test_i18n.py` findet fehlende englische Texte.
- Kommentare und Docstrings sparsam, **auf Deutsch**, im vorhandenen Stil: erklären das Warum, Befunde und
  Entscheidungen, mit Verweis auf die Spezifikation (`SPEC-v2 § …`). Keine Kommentare, die nur den Code
  wiederholen. Bezeichner im Code bleiben Englisch (Ausnahme: Domänenbegriff `rudel`).
- Fehler der API als `Problem` (`server/clubforge/errors.py`), nicht als rohe Exceptions.
- Keine echten Personennamen in Doku, Code oder Commits.

## Pull Requests und Tests auf GitHub

Actions-Minuten sind knapp, deshalb laufen die teuren Tests nur auf Zuruf ([docs/ci.md](docs/ci.md)):

- Ein Push in einen Pull Request startet nur die schnellen Prüfungen (`checks`, `app`). Selten pushen, vorher lokal testen.
- **Vor dem Mergen das Label `server-tests` setzen**, wenn sich Server, Betrieb, `Dockerfile` oder Sync ändern (30 bis 45
  Minuten). Erst wenn alles fertig und lokal grün ist, nicht zum Ausprobieren. Reine Doku braucht das Label nicht.
- **Nie mergen, solange der Lauf fehlt, läuft oder rot ist.** GitHub erzwingt das nicht: Ohne Label sieht der Pull Request
  grün aus, obwohl die Server-Tests nie liefen.
- Der Lauf gilt nur für den Commit, auf dem er lief. Nach einem weiteren Push das Label entfernen und neu setzen:
  `gh pr edit <nr> --remove-label server-tests && gh pr edit <nr> --add-label server-tests`.
- **Vor einem Release** den Workflow `full` von Hand auf `main` starten (Server- und Oberflächentests, 60 bis 90 Minuten) und
  danach nichts mehr auf `main` bringen. Ohne grünen Lauf auf genau diesem Commit baut `release.yml` keine Images.

## Commits

- Kleine, thematisch geschlossene Commits; Betreff auf Deutsch im Format `typ: Kurzbeschreibung`
  (`feat`, `fix`, `docs`, `test`, `chore`).
- Nicht ohne Auftrag committen oder pushen, wenn ein Agent im Auftrag eines Menschen arbeitet.
