variable "hcloud_token" {
  description = "API-Token des Hetzner-Cloud-Projekts (Lesen und Schreiben). Besser über die Umgebungsvariable TF_VAR_hcloud_token setzen als in einer Datei."
  type        = string
  sensitive   = true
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
  description = "Standort (EU: fsn1 Falkenstein, nbg1 Nürnberg, hel1 Helsinki)"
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
  description = "Name einer DNS-Zone in Hetzner DNS im selben Projekt (z. B. mein-verein.de); die drei Einträge werden dann automatisch gesetzt. Leer = DNS selbst setzen."
  type        = string
  default     = ""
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
