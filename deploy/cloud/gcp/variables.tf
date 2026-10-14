variable "project" {
  description = "ID des Google-Cloud-Projekts"
  type        = string
}

variable "region" {
  description = "Region. Für den Datenschutz in der EU bleiben: europe-west3 (Frankfurt), europe-west1 (Belgien), europe-west4 (Niederlande)."
  type        = string
  default     = "europe-west3"
}

variable "zone" {
  description = "Zone innerhalb der Region"
  type        = string
  default     = "europe-west3-a"
}

variable "app_host" {
  description = "Adresse der App, z. B. app.mein-verein.de"
  type        = string
}

variable "sync_host" {
  description = "Adresse des Sync-Dienstes, z. B. sync.mein-verein.de"
  type        = string
}

variable "login_host" {
  description = "Adresse der Anmeldung, z. B. login.mein-verein.de"
  type        = string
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

variable "ssh_user" {
  description = "Benutzername für den SSH-Schlüssel (Konto auf dem Server)"
  type        = string
  default     = "admin"
}

variable "ssh_public_key" {
  description = "Öffentlicher SSH-Schlüssel, z. B. Inhalt von ~/.ssh/id_ed25519.pub"
  type        = string
}

variable "ssh_allowed_cidrs" {
  description = "Adressbereiche, die SSH (Port 22) erreichen dürfen. Vorgabe: alle; besser auf die eigene Adresse beschränken."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "machine_type" {
  description = "Maschinentyp. e2-medium (2 vCPU geteilt, 4 GB) ist der Standard. e2-small (2 GB) reicht für den Bau der Web-App nur mit Swap und ist nicht empfohlen."
  type        = string
  default     = "e2-medium"
}

variable "disk_size_gb" {
  description = "Größe der Systemplatte in GB (pd-balanced; bei Google standardmäßig verschlüsselt)"
  type        = number
  default     = 40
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
  description = "Image-Name in der Registry, ohne Tag. Leer = docker.io/cygnusbn/clubforge (Alternative: ghcr.io/cygnusb/clubforge)"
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
  default     = "https://cygnusb.github.io/clubforge-site/install.sh"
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
