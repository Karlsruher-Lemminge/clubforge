variable "hcloud_token" {
  description = "API-Token des Hetzner-Cloud-Projekts (Lesen und Schreiben). Besser über die Umgebungsvariable TF_VAR_hcloud_token setzen als in einer Datei."
  type        = string
  sensitive   = true
}

variable "app_host" {
  description = "Adresse der App, z. B. app.mein-verein.example"
  type        = string
}

variable "sync_host" {
  description = "Adresse des Sync-Dienstes, z. B. sync.mein-verein.example"
  type        = string
}

variable "login_host" {
  description = "Nur für den eigenen Anmeldedienst Zitadel: seine Adresse, z. B. login.mein-verein.example. Leer = Anmeldung per Link aus der Mail und über Google & Co., ohne dritten DNS-Namen."
  type        = string
  default     = ""
}

variable "admin_email" {
  description = "E-Mail-Adresse der Administration (Let's Encrypt, Hinweise)"
  type        = string
}

variable "club_name" {
  description = "Name des Vereins (Anzeige in App und Anmeldung); ohne Anführungszeichen, $ und Backslash"
  type        = string

  validation {
    condition     = can(regex("^[^'\"$`\\\\]+$", var.club_name))
    error_message = "Der Vereinsname darf keine Anführungszeichen, kein $, keinen Backtick und keinen Backslash enthalten."
  }
}

variable "ssh_public_key" {
  description = "Öffentlicher SSH-Schlüssel für den Zugang als root, z. B. Inhalt von ~/.ssh/id_ed25519.pub"
  type        = string
}

variable "ssh_allowed_cidrs" {
  description = "Adressbereiche, die SSH (Port 22) erreichen dürfen. Vorgabe: alle; besser auf die eigene Adresse beschränken."
  type        = list(string)
  default     = ["0.0.0.0/0", "::/0"]
}

variable "server_type" {
  description = "Servertyp. CAX11 (Ampere/arm64, 2 vCPU, 4 GB) ist der günstige Standard; CX22 (x86, 2 vCPU, 4 GB) tut dasselbe. Verfügbarkeit und Preise stehen in der Hetzner-Konsole."
  type        = string
  default     = "cax11"
}

variable "location" {
  description = "Standort. ARM/CAX und Intel nur in fsn1 (Falkenstein), nbg1 (Nürnberg) und hel1 (Helsinki); AMD auch in ash (Ashburn), hil (Hillsboro) und sin (Singapur). Object Storage nur in den EU-Standorten. EU bleibt die Empfehlung."
  type        = string
  default     = "fsn1"
}

variable "image" {
  description = "Betriebssystem-Image"
  type        = string
  default     = "ubuntu-24.04"
}

variable "server_backups" {
  description = "Tägliche Server-Backups von Hetzner (kostet 20 % des Serverpreises). Ersetzt nicht das verschlüsselte Backup von clubforge."
  type        = bool
  default     = false
}

variable "volume_size_gb" {
  description = "Größe eines zusätzlichen Volumes in GB (0 = keins), z. B. für lokale Backups. Wird unter /mnt/HC_Volume_<id> eingehängt."
  type        = number
  default     = 0
}

variable "dns_zone" {
  description = "Name einer DNS-Zone in Hetzner DNS im selben Projekt (z. B. mein-verein.example); die Einträge für alle Namen werden dann automatisch gesetzt. Leer = DNS selbst setzen."
  type        = string
  default     = ""
}

variable "clubforge_version" {
  description = "Version von clubforge, z. B. 0.1.0 (Image-Tag ohne v); leer = neueste"
  type        = string
  default     = ""

  validation {
    condition     = var.clubforge_version == "" || can(regex("^[0-9]+\\.[0-9]+\\.[0-9]+([-+][0-9A-Za-z.-]+)?$", var.clubforge_version))
    error_message = "Die Version hat die Form x.y.z (ohne v), z. B. 0.1.0."
  }
}

variable "clubforge_image" {
  description = "Image-Name in der Registry, ohne Tag. Leer = docker.io/clubforgeapp/clubforge (Alternative: ghcr.io/karlsruher-lemminge/clubforge)"
  type        = string
  default     = ""

  validation {
    condition     = var.clubforge_image == "" || can(regex("^[a-z0-9.-]+(:[0-9]+)?(/[a-z0-9._-]+)+$", var.clubforge_image))
    error_message = "Der Image-Name hat die Form registry/konto/name, ohne Tag."
  }
}

variable "install_url" {
  description = "Adresse des Installationsskripts. Es kommt von der Projektwebseite, nicht aus dem (privaten) Git-Repository."
  type        = string
  default     = "https://karlsruher-lemminge.github.io/clubforge-site/install.sh"
}

variable "install_sha256" {
  description = "Erwartete SHA-256-Prüfsumme von install.sh (hex). Leer = die Prüfsumme neben dem Skript auf der Webseite (schützt vor Übertragungsfehlern, nicht vor einer manipulierten Webseite)."
  type        = string
  default     = ""

  validation {
    condition     = var.install_sha256 == "" || can(regex("^[0-9a-f]{64}$", var.install_sha256))
    error_message = "install_sha256 ist ein SHA-256 in Kleinbuchstaben-Hex (64 Zeichen)."
  }
}

variable "age_recipient" {
  description = "Öffentlicher age-Schlüssel (age1…) für die Backups. Leer = der Server erzeugt ein Paar (geheimer Schlüssel in /root/clubforge-backup-key.txt)."
  type        = string
  default     = ""
}

variable "short_name" {
  description = "Kurzname des Vereins (Standard: Vereinsname)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[^'\"$`\\\\]*$", var.short_name))
    error_message = "Keine Anführungszeichen, kein $, Backtick oder Backslash."
  }
}

variable "logo" {
  description = "Logo für dunklen Grund (weiß/hell): https-Adresse einer SVG-, PNG-, WebP- oder JPEG-Datei bis 2 MB. Der Server lädt sie bei der Installation."
  type        = string
  default     = ""
  validation {
    condition     = var.logo == "" || can(regex("^https://[^'\" ]+\\.(svg|png|webp|jpe?g)(\\?[^'\" ]*)?$", lower(var.logo)))
    error_message = "https-Adresse einer SVG-, PNG-, WebP- oder JPEG-Datei."
  }
}

variable "logo_light" {
  description = "Logo für hellen Grund (dunkel), z. B. für die Anmeldeseite im hellen Modus; wie logo"
  type        = string
  default     = ""
  validation {
    condition     = var.logo_light == "" || can(regex("^https://[^'\" ]+\\.(svg|png|webp|jpe?g)(\\?[^'\" ]*)?$", lower(var.logo_light)))
    error_message = "https-Adresse einer SVG-, PNG-, WebP- oder JPEG-Datei."
  }
}

variable "favicon" {
  description = "Symbol für den Browser-Tab (https-Adresse); ohne Angabe wird das Logo für hellen Grund bzw. das Logo genommen"
  type        = string
  default     = ""
  validation {
    condition     = var.favicon == "" || can(regex("^https://[^'\" ]+\\.(svg|png|webp|jpe?g)(\\?[^'\" ]*)?$", lower(var.favicon)))
    error_message = "https-Adresse einer SVG-, PNG-, WebP- oder JPEG-Datei."
  }
}

variable "color_primary" {
  description = "Hauptfarbe als #rrggbb (Schaltflächen, Links); leer = Standard"
  type        = string
  default     = ""
  validation {
    condition     = var.color_primary == "" || can(regex("^#[0-9a-fA-F]{6}$", var.color_primary))
    error_message = "Farbe der Form #rrggbb."
  }
}

variable "color_dark" {
  description = "Dunkle Farbe als #rrggbb (Kopfzeile, dunkler Grund; weißer Text muss darauf lesbar sein); leer = Standard"
  type        = string
  default     = ""
  validation {
    condition     = var.color_dark == "" || can(regex("^#[0-9a-fA-F]{6}$", var.color_dark))
    error_message = "Farbe der Form #rrggbb."
  }
}

variable "color_accent" {
  description = "Akzentfarbe als #rrggbb (auf dunklem Grund); leer = Standard"
  type        = string
  default     = ""
  validation {
    condition     = var.color_accent == "" || can(regex("^#[0-9a-fA-F]{6}$", var.color_accent))
    error_message = "Farbe der Form #rrggbb."
  }
}

variable "color_signal" {
  description = "Signalfarbe als #rrggbb (Ungelesen-Zähler); leer = Standard"
  type        = string
  default     = ""
  validation {
    condition     = var.color_signal == "" || can(regex("^#[0-9a-fA-F]{6}$", var.color_signal))
    error_message = "Farbe der Form #rrggbb."
  }
}

variable "group_one" {
  description = "Begriff für eine Gruppe (Einzahl), z. B. Team; leer = Gruppe (Mehrzahl Gruppen, weiblich)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[^'\"$`\\\\]*$", var.group_one))
    error_message = "Keine Anführungszeichen, kein $, Backtick oder Backslash."
  }
}

variable "group_other" {
  description = "Begriff für mehrere Gruppen (Mehrzahl), z. B. Gruppen"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[^'\"$`\\\\]*$", var.group_other))
    error_message = "Keine Anführungszeichen, kein $, Backtick oder Backslash."
  }
}

variable "group_gender" {
  description = "Grammatisches Geschlecht des Gruppenbegriffs: m, f oder n (leer = n bei eigenem Begriff)"
  type        = string
  default     = ""
  validation {
    condition     = contains(["", "m", "f", "n"], var.group_gender)
    error_message = "m, f oder n."
  }
}

variable "admin_first" {
  description = "Vorname der ersten Admin-Person; mit admin_last legt der Installer das Konto gleich an (Anmelde-Link, mit Zitadel ein Einmalpasswort, in /root/clubforge-erste-anmeldung.txt auf dem Server)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[^'\"$`\\\\]*$", var.admin_first))
    error_message = "Keine Anführungszeichen, kein $, Backtick oder Backslash."
  }
}

variable "admin_last" {
  description = "Nachname der ersten Admin-Person (siehe admin_first)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[^'\"$`\\\\]*$", var.admin_last))
    error_message = "Keine Anführungszeichen, kein $, Backtick oder Backslash."
  }
}

variable "s3_endpoint" {
  description = "Endpunkt des Object Storage für Anhänge (S3-kompatibel), z. B. https://fsn1.your-objectstorage.com; leer = keine Anhänge. Bucket und Zugangsschlüssel legt ihr beim Anbieter an (docs/betrieb/anhaenge.md)."
  type        = string
  default     = ""
  validation {
    condition     = var.s3_endpoint == "" || can(regex("^https://[A-Za-z0-9.-]+(:[0-9]+)?$", var.s3_endpoint))
    error_message = "https-Adresse ohne Pfad, z. B. https://fsn1.your-objectstorage.com."
  }
}

variable "s3_region" {
  description = "Region des Object Storage, z. B. fsn1 (Hetzner) oder eu-central-1 (AWS)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[A-Za-z0-9._-]*$", var.s3_region))
    error_message = "Nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich."
  }
}

variable "s3_bucket" {
  description = "Bucket für Anhänge; eigener Bucket, nicht der der Backups"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[A-Za-z0-9._-]*$", var.s3_bucket))
    error_message = "Nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich."
  }
}

variable "s3_access_key" {
  description = "Access Key des Object Storage (nur für den Anhänge-Bucket berechtigt)"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[A-Za-z0-9._-]*$", var.s3_access_key))
    error_message = "Nur Buchstaben, Ziffern, Punkt, Unterstrich und Bindestrich."
  }
}

variable "s3_secret_key" {
  description = "Secret Key des Object Storage. Landet im user-data des Servers (beim Anbieter und auf dem Server lesbar); sicherer: leer lassen und CF_S3_SECRET_KEY nach der Installation in /opt/clubforge/deploy/.env eintragen. Besser über TF_VAR_s3_secret_key setzen als in einer Datei."
  type        = string
  default     = ""
  sensitive   = true
  validation {
    condition     = can(regex("^[A-Za-z0-9+/=._-]*$", var.s3_secret_key))
    error_message = "Nur Buchstaben, Ziffern und + / = . _ -."
  }
}

variable "s3_prefix" {
  description = "Präfix im Bucket (optional), z. B. anhaenge; nie dasselbe wie bei den Backups"
  type        = string
  default     = ""
  validation {
    condition     = can(regex("^[A-Za-z0-9._/-]*$", var.s3_prefix))
    error_message = "Nur Buchstaben, Ziffern, Punkt, Unterstrich, Bindestrich und Schrägstrich."
  }
}
