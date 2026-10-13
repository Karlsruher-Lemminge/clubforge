variable "region" {
  description = "AWS-Region. Für den Datenschutz in der EU bleiben: eu-central-1 (Frankfurt), eu-north-1 (Stockholm), eu-west-1 (Irland)."
  type        = string
  default     = "eu-central-1"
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
  description = "Öffentlicher SSH-Schlüssel, z. B. Inhalt von ~/.ssh/id_ed25519.pub"
  type        = string
}

variable "ssh_allowed_cidrs" {
  description = "IPv4-Adressbereiche, die SSH (Port 22) erreichen dürfen. Vorgabe: alle; besser auf die eigene Adresse beschränken."
  type        = list(string)
  default     = ["0.0.0.0/0"]
}

variable "instance_type" {
  description = "EC2-Instanztyp. t4g.medium (arm64, 2 vCPU, 4 GB) ist der günstige Standard; t3.medium (x86) entsprechend. t4g.small hat nur 2 GB und reicht für den Bau der Web-App nicht."
  type        = string
  default     = "t4g.medium"
}

variable "architecture" {
  description = "CPU-Architektur des Images: arm64 (passend zu t4g, c7g …) oder amd64 (passend zu t3, m6i …)"
  type        = string
  default     = "arm64"

  validation {
    condition     = contains(["arm64", "amd64"], var.architecture)
    error_message = "architecture muss arm64 oder amd64 sein."
  }
}

variable "disk_size_gb" {
  description = "Größe der Systemplatte in GB (verschlüsselt, gp3)"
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
