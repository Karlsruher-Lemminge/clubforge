provider "google" {
  project = var.project
  region  = var.region
  zone    = var.zone
}

locals {
  # Adressen mit DNS-Eintrag; login_host ist leer, wenn Zitadel nicht dabei ist
  hosts = compact([var.app_host, var.sync_host, var.login_host])
  brand_args = { for k, v in {
    "--short-name"   = var.short_name
    "--logo"         = var.logo
    "--logo-light"   = var.logo_light
    "--favicon"      = var.favicon
    "--primary"      = var.color_primary
    "--dark"         = var.color_dark
    "--accent"       = var.color_accent
    "--signal"       = var.color_signal
    "--group-one"    = var.group_one
    "--group-other"  = var.group_other
    "--group-gender" = var.group_gender
    "--admin-first"  = var.admin_first
    "--admin-last"   = var.admin_last
  } : k => v if v != "" }
  user_data = templatefile("${path.module}/../cloud-init.yaml.tftpl", {
    app_host       = var.app_host
    sync_host      = var.sync_host
    login_host     = var.login_host
    admin_email    = var.admin_email
    club_name      = var.club_name
    version        = var.clubforge_version
    image          = var.clubforge_image
    install_url    = var.install_url
    install_sha256 = var.install_sha256
    age_recipient  = var.age_recipient
    brand_args     = local.brand_args
    s3_endpoint    = var.s3_endpoint
    s3_region      = var.s3_region
    s3_bucket      = var.s3_bucket
    s3_access_key  = var.s3_access_key
    s3_secret_key  = var.s3_secret_key
    s3_prefix      = var.s3_prefix
  })
}

# Ubuntu 24.04 LTS (x86_64). Die Debian-Images von Google bringen kein cloud-init mit; die Ubuntu-Images lesen das
# Metadatenfeld "user-data".
data "google_compute_image" "ubuntu" {
  family  = "ubuntu-2404-lts-amd64"
  project = "ubuntu-os-cloud"
}

# Eigenes Netz statt "default": Das Standardnetz bringt Regeln mit (SSH und RDP aus dem ganzen Internet), die ssh_allowed_cidrs aushebeln
resource "google_compute_network" "clubforge" {
  name                    = "clubforge"
  auto_create_subnetworks = false
}

resource "google_compute_subnetwork" "clubforge" {
  name          = "clubforge"
  region        = var.region
  network       = google_compute_network.clubforge.id
  ip_cidr_range = "10.10.0.0/24"
}

# Feste öffentliche Adresse, damit die DNS-Einträge einen Neustart überleben
resource "google_compute_address" "clubforge" {
  name         = "clubforge"
  region       = var.region
  address_type = "EXTERNAL"
}

resource "google_compute_firewall" "web" {
  name          = "clubforge-web"
  network       = google_compute_network.clubforge.name
  direction     = "INGRESS"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["clubforge"]

  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
}

resource "google_compute_firewall" "ssh" {
  name          = "clubforge-ssh"
  network       = google_compute_network.clubforge.name
  direction     = "INGRESS"
  source_ranges = var.ssh_allowed_cidrs
  target_tags   = ["clubforge"]

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}

resource "google_compute_instance" "clubforge" {
  name         = "clubforge"
  machine_type = var.machine_type
  zone         = var.zone
  tags         = ["clubforge"]

  boot_disk {
    initialize_params {
      image = data.google_compute_image.ubuntu.self_link
      size  = var.disk_size_gb
      type  = "pd-balanced"
    }
  }

  network_interface {
    subnetwork = google_compute_subnetwork.clubforge.id
    access_config {
      nat_ip = google_compute_address.clubforge.address
    }
  }

  metadata = {
    user-data              = local.user_data
    ssh-keys               = "${var.ssh_user}:${var.ssh_public_key}"
    block-project-ssh-keys = "true"
  }

  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }

  # Änderungen an user-data und Image betreffen nur Neubauten; ein laufender Server wird nicht ersetzt
  lifecycle {
    ignore_changes = [metadata["user-data"], boot_disk[0].initialize_params[0].image]
  }
}
