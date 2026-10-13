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

variable "repo_url" {
  description = "Git-Adresse des clubforge-Codes"
  type        = string
  default     = "https://github.com/cygnusb/clubforge.git"
}

variable "ref" {
  description = "Version (Git-Tag, z. B. v0.1.0); leer = neuestes Tag"
  type        = string
  default     = ""
}

variable "age_recipient" {
  description = "Öffentlicher age-Schlüssel (age1…) für die Backups. Leer = der Server erzeugt ein Paar (geheimer Schlüssel in /root/clubforge-backup-key.txt)."
  type        = string
  default     = ""
}
