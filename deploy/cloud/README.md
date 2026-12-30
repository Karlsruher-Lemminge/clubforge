# Anbieter-Vorlagen (OpenTofu / Terraform)

Je Anbieter eine kleine Vorlage, die **Server, Firewall (22/80/443), feste IP-Adresse** anlegt und den Server beim ersten Start
mit [`install.sh`](../install.sh) per cloud-init einrichten lässt. Am Ende geben sie IP-Adresse und die nächsten Schritte (DNS)
aus. Die allgemeine Anleitung steht in [docs/betrieb/](../../docs/betrieb/README.md).

| Anbieter | Verzeichnis | Server (Vorgabe) | Kosten grob | Region (EU) |
|---|---|---|---|---|
| **Hetzner Cloud** (Hauptweg) | [hetzner/](hetzner/README.md) | CAX11 (arm64, 2 vCPU, 4 GB) | 7 bis 8 € / Monat | EU-Vorgabe: Falkenstein, Nürnberg, Helsinki (CAX11 nur dort). AMD-Cloud auch Ashburn, Hillsboro, Singapur |
| AWS | [aws/](aws/README.md) | EC2 t4g.medium (arm64, 4 GB) + Elastic IP | 25 bis 35 € / Monat | Frankfurt (`eu-central-1`) |
| Google Cloud | [gcp/](gcp/README.md) | Compute Engine e2-medium (4 GB) + statische IP | 25 bis 35 € / Monat | Frankfurt (`europe-west3`) |

Kosten sind Richtwerte (Winter 2026), Preise vor der Bestellung beim Anbieter prüfen.

## Gemeinsamer Ablauf

1. [OpenTofu](https://opentofu.org/) (oder Terraform ab 1.6) installieren, Zugang beim Anbieter einrichten (Token bzw.
   Konto-Anmeldung). **Zugangsdaten gehören in Umgebungsvariablen, nicht in Dateien.**
2. Im Verzeichnis des Anbieters: `cp terraform.tfvars.example terraform.tfvars`, Werte eintragen (Namen, E-Mail,
   Vereinsname, SSH-Schlüssel).
3. **Zweistufig starten**, damit der DNS stimmt, wenn der Server hochfährt: Zuerst nur die feste IP anlegen
   (`tofu apply -target=<IP-Ressource>`; die README nennt sie), DNS-Einträge setzen, dann `tofu apply` für den Rest.
   Ohne dieses Vorgehen bricht die automatische Installation bei der DNS-Prüfung ab; dann nach dem Setzen der Einträge auf dem
   Server `sudo /root/clubforge-install.sh` ausführen.
4. `tofu output naechste_schritte` zeigt die Schritte mit der echten IP. Fortschritt der Installation:
   `tofu output installationsprotokoll`.
5. Erste Admin-Person anlegen ([Erster Login](../../docs/betrieb/erster-login.md)), Backup-Schlüssel sichern.

Den Zustand (`terraform.tfstate`) bewahrt OpenTofu lokal im Verzeichnis auf; er enthält Details der Ressourcen (bei Hetzner
Token-freie, aber betriebsrelevante Angaben, `user_data` mit euren Adressen). Die Datei ist per `.gitignore` ausgeschlossen. Für
den Dauerbetrieb den Zustand sichern (oder ein Remote-Backend konfigurieren).

## Was die Vorlagen nicht tun

- Keine Zugangsdaten, keine Konten. Die Vorlage für Hetzner ist auf echter Hardware erprobt
  ([Erprobt](../../docs/betrieb/erprobt.md)), AWS und Google Cloud sind nur mit `tofu fmt` und `tofu validate` geprüft, nicht mit
  `tofu apply`. Den ersten `tofu plan` genau ansehen.
- Kein verschlüsselter Datenträger (LUKS), siehe [Datenschutz](../../docs/betrieb/datenschutz.md#3-verschlüsselung).
- Keine Überwachung und keine Backup-Kopie im Objektspeicher; beides in `deploy/.env` bzw. beim Anbieter ergänzen.
- Kein Bucket für Anhänge: Object Storage (optional, [Anhänge](../../docs/betrieb/anhaenge.md)) legt ihr beim Anbieter an; die Vorlagen
  reichen nur Endpunkt, Bucket und Zugangsschlüssel (`s3_*`) durch.

## Die cloud-init-Vorlage

[`cloud-init.yaml.tftpl`](cloud-init.yaml.tftpl) ist der gemeinsame Baustein: sie schreibt ein Skript, das `install.sh` von der
Projektseite lädt (Prüfsumme wie dort veröffentlicht oder die selbst eingetragene `install_sha256`) und `install.sh --yes`
aufruft; der Installer zieht dann das fertige Image. Git oder Zugangsdaten zum Repository braucht der Server nicht.
Steuerbar über `clubforge_version` (z. B. `0.9.1`; leer = neueste), `clubforge_image` (leer = `docker.io/clubforgeapp/clubforge`),
`install_url` und `install_sha256`. Für Anhänge: `s3_endpoint`, `s3_region`, `s3_bucket`, `s3_access_key`, `s3_prefix` und `s3_secret_key` (sensitiv; steht dann im user-data, lieber
nach der Installation in die `.env`). Wer ohne OpenTofu per Hand einen Server anlegt, nimmt
[`deploy/cloud-init.yaml`](../cloud-init.yaml) (dieselbe Einrichtung als fertige Datei zum Anpassen).
