# Vom leeren Konto zum laufenden Vereinsserver (Hetzner)

Diese Anleitung führt Schritt für Schritt von einem frischen Hetzner-Konto zu einem laufenden clubforge im Design des Vereins,
mit Zertifikat, Backup und erster Admin-Person. Sie nutzt die OpenTofu-Vorlage [`deploy/cloud/hetzner`](../../deploy/cloud/hetzner/README.md).
Wer lieber auf einem schon gemieteten Server per SSH installiert, nimmt [Installation, Weg A](installation.md#a-installer).
Dauer: etwa eine Stunde, davon die meiste Zeit Konto, DNS und Warten auf die DNS-Verbreitung; die Installation selbst dauert wenige Minuten. Der Ablauf ist auf echter Hardware erprobt
([Erprobt](erprobt.md)).

## Was ihr vorher braucht

- Eine Domain, bei der ihr DNS-Einträge setzen könnt, und drei Namen dafür, z. B. `app.mein-verein.example`, `sync.mein-verein.example`,
  `login.mein-verein.example` ([DNS](dns.md)).
- Einen Rechner mit Terminal, SSH-Schlüssel (`ssh-keygen -t ed25519`, falls ihr keinen habt) und [OpenTofu](https://opentofu.org/docs/intro/install/)
  (`brew install opentofu`).
- Ein Logo als SVG oder PNG unter einer https-Adresse (z. B. auf der Vereinswebseite) oder als Datei, dazu zwei bis drei Farben (`#rrggbb`).
- Einen Passwortmanager mit Zugang für zwei Personen ([Voraussetzungen](voraussetzungen.md)).

## 1. Konto, Projekt, API-Token

1. Bei [console.hetzner.cloud](https://console.hetzner.cloud/) ein Konto anlegen und ein **eigenes Projekt** für clubforge erstellen.
2. Im Projekt unter **Sicherheit → API-Token** ein Token mit Lesen und Schreiben anlegen. Es wird nur einmal angezeigt.
3. Das Token im Terminal setzen (nicht in Dateien schreiben):

   ```bash
   export TF_VAR_hcloud_token='…'
   ```

4. Den **Auftragsverarbeitungsvertrag** in der Konsole abschließen ([Datenschutz](datenschutz.md)).

## 2. Werte eintragen

```bash
# Die Vorlagen stecken im Image; mit Docker auf eurem Rechner herausholen (kein Zugang zum Repository nötig):
cid=$(docker create docker.io/clubforgeapp/clubforge:0.2.0)
docker cp "$cid:/opt/clubforge/deploy/cloud" ./clubforge-cloud && docker rm "$cid"
cd clubforge-cloud/hetzner
cp terraform.tfvars.example terraform.tfvars
$EDITOR terraform.tfvars
```

Ein ausgefülltes Beispiel mit Vereinsdesign und erster Admin-Person:

```hcl
app_host       = "app.mein-verein.example"
sync_host      = "sync.mein-verein.example"
login_host     = "login.mein-verein.example"
admin_email    = "vorstand@mein-verein.example"
club_name      = "Radtreff Beispiel"
ssh_public_key = "ssh-ed25519 AAAA… name@rechner"
ssh_allowed_cidrs = ["203.0.113.7/32"]          # nur eure Adresse darf per SSH

clubforge_version = "0.2.0"

short_name     = "Radtreff"
logo           = "https://mein-verein.example/logo-weiss.svg"    # für dunklen Grund
logo_light     = "https://mein-verein.example/logo-dunkel.svg"   # für hellen Grund
color_primary  = "#117733"
color_dark     = "#0a2a14"
color_accent   = "#88ccaa"
group_one      = "Gruppe"
group_other    = "Gruppen"
group_gender   = "f"

admin_first    = "Vera"
admin_last     = "Vorstand"
```

Alle Variablen stehen in [`variables.tf`](../../deploy/cloud/hetzner/variables.tf), die Bedeutung der Markenangaben auf der Seite
[Vereinsmarke](vereinsmarke.md). Tipp: einen eigenen Backup-Schlüssel vorab erzeugen (`age-keygen -o schluessel.txt`) und den öffentlichen
Teil als `age_recipient = "age1…"` eintragen; dann entsteht auf dem Server keine Schlüsseldatei.

## 3. Feste IP anlegen und DNS setzen

```bash
tofu init
tofu apply -target=hcloud_primary_ip.v4
tofu output ipv4
```

Bei der Domain die A-Einträge für die drei Namen auf diese IP setzen (oder `dns_zone` in Hetzner DNS nutzen) und prüfen:

```bash
dig +short app.mein-verein.example        # muss die IP zeigen
```

Setzt **keinen** AAAA-Eintrag, solange ihr nicht sicher seid ([DNS](dns.md#ipv6)).

## 4. Server anlegen

```bash
tofu plan          # lesen: Server, Firewall (22/80/443), IPs
tofu apply
```

Der Server startet, lädt `install.sh` von der Projektseite (prüft die Prüfsumme), zieht das fertige Image und richtet alles ein.
Fortschritt:

```bash
$(tofu output -raw installationsprotokoll)
```

Nach einigen Minuten steht am Ende der Bericht von `check.sh`: alle Punkte `OK`, echte Zertifikate für alle drei Namen. Bricht die
Installation wegen DNS ab, nach dem Setzen der Einträge auf dem Server `sudo /root/clubforge-install.sh` ausführen.

## 5. Anmelden

1. `https://app.mein-verein.example` öffnen: Name, Farben und Logo des Vereins sind schon da.
2. Das Einmalpasswort der ersten Admin-Person holen (wenn `admin_first/admin_last` gesetzt waren):

   ```bash
   ssh root@<ipv4> cat /root/clubforge-erste-anmeldung.txt
   ssh root@<ipv4> rm /root/clubforge-erste-anmeldung.txt     # nach dem Weitergeben
   ```

   Ohne die Angabe: `ssh root@<ipv4> sudo -u clubforge /opt/clubforge/deploy/admin.sh vorstand@mein-verein.example Vera Vorstand`.
3. Mit E-Mail-Adresse und Einmalpasswort anmelden und ein neues Passwort setzen ([Erster Login](erster-login.md)).

## 6. Backup-Schlüssel sichern

Ohne den geheimen Schlüssel lässt sich kein Backup lesen. Hattet ihr keinen `age_recipient` angegeben:

```bash
ssh root@<ipv4> cat /root/clubforge-backup-key.txt      # in den Passwortmanager (zwei Personen)
ssh root@<ipv4> rm /root/clubforge-backup-key.txt
```

Dann einmal den Restore-Test machen (nimmt das neueste Backup): `sudo -u clubforge /opt/clubforge/deploy/backup.sh`, danach
`restore.sh --identity schluessel.txt --verify` ([Backups](backups.md)).

## 7. Weiter

- Mail einrichten ([Mail](mail.md)), Überwachung ([Überwachung](ueberwachung.md)).
- Design nachträglich ändern: `deploy/branding.sh` ([Vereinsmarke](vereinsmarke.md)).
- Neue Versionen: `deploy/update.sh` ([Updates](updates.md)).

## Abbau

`tofu destroy` entfernt Server, IPs, Firewall und DNS-Einträge dieser Vorlage; vorher Backups sichern
([Deinstallation](deinstallation.md)).
