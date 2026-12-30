# AWS (EC2)

| Was | Vorgabe | Kosten grob |
|---|---|---|
| Instanz | EC2 `t4g.medium` (arm64, 2 vCPU, 4 GB), Ubuntu 24.04 | ca. 31 € / Monat |
| Platte | 40 GB gp3, verschlüsselt | ca. 4 € / Monat |
| Elastic IP | feste IPv4 | ca. 4 € / Monat (öffentliche IPv4 wird berechnet) |
| Datenverkehr | gering | wenige € |
| Region | `eu-central-1` (Frankfurt) | |

Gesamt grob 35 bis 45 € im Monat, mit 19 % Umsatzsteuer (Stand Dezember 2026). `t4g.small` (2 GB) reicht für den Betrieb nicht. Wer x86 will: `instance_type = "t3.medium"` und
`architecture = "amd64"`.

## Schritt für Schritt

1. **AWS-Konto** mit Zahlungsmittel; für den Betrieb keinen Root-Zugang nutzen, sondern einen IAM-Benutzer bzw. IAM Identity Center
   mit Rechten für EC2 (Instanzen, Sicherheitsgruppen, Elastic IPs, Schlüsselpaare) und Lesezugriff auf SSM-Parameter.
2. **Zugang in die Umgebung** (keine Schlüssel in Dateien): `aws configure sso` bzw. `export AWS_PROFILE=...`, alternativ
   `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` nur für die Sitzung.
3. **AVV:** Das AWS Data Processing Addendum gilt über die Servicebedingungen; die Region in der EU belassen
   ([Datenschutz](../../../docs/betrieb/datenschutz.md)).
4. Werte eintragen:

   ```bash
   cd deploy/cloud/aws
   cp terraform.tfvars.example terraform.tfvars
   $EDITOR terraform.tfvars
   ```

5. **Erst die feste IP**, damit der DNS vor dem Start steht:

   ```bash
   tofu init
   tofu apply -target=aws_eip.clubforge
   tofu output ipv4
   ```

6. **DNS:** A-Einträge für `app.` und `sync.` (mit Zitadel auch `login.`) auf die Elastic IP setzen und mit `dig` prüfen
   ([DNS](../../../docs/betrieb/dns.md)). Route 53 lässt sich ergänzen, die Vorlage legt keine Einträge an. Dann den Rest anlegen:
   `tofu plan` genau lesen, `tofu apply`. Bricht die Installation trotzdem wegen DNS ab, nach dem Setzen der Einträge
   `ssh ubuntu@<ipv4> sudo /root/clubforge-install.sh`.
7. Fortschritt: `$(tofu output -raw installationsprotokoll)`; danach Admin-Person und Backup-Schlüssel wie in der Ausgabe
   `tofu output naechste_schritte`. Der SSH-Benutzer heißt `ubuntu` (dann `sudo`).

## Hinweise

- **Security Group:** 22 (mit `ssh_allowed_cidrs` einschränken), 80 und 443 aus dem Internet, ausgehend alles.
- **Platte** ist verschlüsselt (AWS-Schlüssel); IMDSv2 ist erzwungen.
- **Lightsail** statt EC2? Geht, aber Lightsail behandelt „Launch script“ als Shell-Skript, nicht als cloud-init: Instanz
  (Ubuntu 24.04, 4 GB Plan, statische IP, Ports 80/443 in der Lightsail-Firewall) anlegen und den Installer per SSH starten
  ([Installation A](../../../docs/betrieb/installation.md#a-installer)). Die Vorlage hier deckt Lightsail nicht ab.
- **Abbau:** `tofu destroy`; Elastic IP, Instanz, Sicherheitsgruppe und Platte werden entfernt. Snapshots, die ihr selbst
  angelegt habt, nicht.

## Object Storage für Anhänge (optional)

Ohne Object Storage gibt es keine Anhänge, alles andere läuft ([docs/betrieb/anhaenge.md](../../../docs/betrieb/anhaenge.md)).
Die Vorlage legt keinen Bucket an. Von Hand: S3-Bucket in einer EU-Region (z. B. `eu-central-1`) ohne öffentlichen Zugriff, dazu ein
IAM-Benutzer mit Zugriffsschlüssel, dessen Richtlinie nur `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject` und `s3:ListBucket` auf
diesen Bucket erlaubt. Dann in der `terraform.tfvars`:

```
s3_endpoint   = "https://s3.eu-central-1.amazonaws.com"
s3_region     = "eu-central-1"
s3_bucket     = "mein-verein-anhaenge"
s3_access_key = "ACCESS-KEY"
```

Der Secret Key (`s3_secret_key`, sensitiv) landet im user-data und ist dort lesbar. Sicherer: weglassen und nach der Installation
`CF_S3_SECRET_KEY=…` in `/opt/clubforge/deploy/.env` eintragen, dann `docker compose up -d api worker`.
