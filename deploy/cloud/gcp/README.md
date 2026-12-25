# Google Cloud (Compute Engine)

| Was | Vorgabe | Kosten grob |
|---|---|---|
| VM | `e2-medium` (2 vCPU geteilt, 4 GB), Ubuntu 24.04 LTS (x86_64) | ca. 25 € / Monat |
| Platte | 40 GB pd-balanced (standardmäßig verschlüsselt) | ca. 4 € / Monat |
| Statische externe IP | `google_compute_address` | ca. 3 € / Monat (solange sie genutzt wird) |
| Datenverkehr | gering | wenige € |
| Region | `europe-west3` (Frankfurt) | |

Gesamt grob 25 bis 35 € im Monat. `e2-small` (2 GB) ist knapp: der Bau der Web-App braucht Arbeitsspeicher; ohne Swap scheitert er, deshalb
`e2-medium` als Vorgabe.

Das Image ist **Ubuntu 24.04**, nicht Debian: Googles Debian-Images bringen kein cloud-init mit. Die Vorlage übergibt die
Einrichtung als Metadatenfeld `user-data`, das die Ubuntu-Images lesen.

## Schritt für Schritt

1. **Projekt** in der [Google Cloud Console](https://console.cloud.google.com/) anlegen, **Abrechnung** verknüpfen, Compute Engine
   aktivieren: `gcloud services enable compute.googleapis.com --project <projekt-id>`.
2. **Anmeldung** für OpenTofu, ohne Schlüsseldateien: `gcloud auth application-default login`.
3. **AVV:** Das Cloud Data Processing Addendum in der Console annehmen ([Datenschutz](../../../docs/betrieb/datenschutz.md)); die Region in der EU belassen.
4. Werte eintragen:

   ```bash
   cd deploy/cloud/gcp
   cp terraform.tfvars.example terraform.tfvars
   $EDITOR terraform.tfvars          # project, Namen, E-Mail, Vereinsname, SSH-Schlüssel, ssh_allowed_cidrs
   ```

5. **Erst die feste IP**, damit der DNS vor dem Start steht:

   ```bash
   tofu init
   tofu apply -target=google_compute_address.clubforge
   tofu output ipv4
   ```

   Danach A-Einträge für `app.` und `sync.` (mit Zitadel auch `login.`) auf diese IP setzen ([DNS](../../../docs/betrieb/dns.md)), mit `dig` prüfen.

6. **Den Rest anlegen:** `tofu plan` genau lesen, dann `tofu apply`.
7. Fortschritt: `$(tofu output -raw installationsprotokoll)`; danach Admin-Person und Backup-Schlüssel wie in
   `tofu output naechste_schritte`. Der SSH-Benutzer ist `ssh_user` (Vorgabe `admin`, mit `sudo`). Bricht die Installation wegen DNS ab:
   nach dem Setzen der Einträge `ssh admin@<ipv4> sudo /root/clubforge-install.sh`.

## Hinweise

- **Netz und Firewall:** Die Vorlage legt ein eigenes Netz `clubforge` an (nicht das `default`-Netz, dessen Regeln SSH und RDP aus dem
  ganzen Internet öffnen). Eingehend gilt: 80/443 aus dem Internet, 22 nur aus `ssh_allowed_cidrs`, sonst nichts.
- **SSH-Schlüssel:** Projektweite Schlüssel sind abgeschaltet (`block-project-ssh-keys`); es gilt der Schlüssel aus der Vorlage.
- **Shielded VM** (Secure Boot, vTPM) ist eingeschaltet.
- **Abbau:** `tofu destroy` entfernt VM, Adresse und Regeln.

## Object Storage für Anhänge (optional)

Ohne Object Storage gibt es keine Anhänge, alles andere läuft ([docs/betrieb/anhaenge.md](../../../docs/betrieb/anhaenge.md)).
Die Vorlage legt keinen Bucket an. Von Hand: Cloud-Storage-Bucket in einer EU-Region (z. B. `europe-west3`) mit einheitlichem
Zugriff und ohne öffentlichen Zugriff, dazu ein Dienstkonto mit der Rolle „Storage-Objekt-Administrator“ nur auf diesem Bucket und
unter Cloud Storage, Einstellungen, Interoperabilität ein HMAC-Schlüssel für das Dienstkonto. Dann in der `terraform.tfvars`:

```
s3_endpoint   = "https://storage.googleapis.com"
s3_region     = "europe-west3"
s3_bucket     = "mein-verein-anhaenge"
s3_access_key = "HMAC-ZUGRIFFSSCHLÜSSEL"
```

Der Secret Key (`s3_secret_key`, sensitiv) landet im user-data und ist dort lesbar. Sicherer: weglassen und nach der Installation
`CF_S3_SECRET_KEY=…` in `/opt/clubforge/deploy/.env` eintragen, dann `docker compose up -d api worker`.
