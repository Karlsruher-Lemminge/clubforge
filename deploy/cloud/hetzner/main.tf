provider "hcloud" {
  token = var.hcloud_token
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
  labels = { app = "clubforge" }
}

resource "hcloud_ssh_key" "admin" {
  name       = "clubforge-admin"
  public_key = var.ssh_public_key
  labels     = local.labels
}

# Feste IPv4-Adresse, damit die DNS-Einträge einen Neubau des Servers überleben
resource "hcloud_primary_ip" "v4" {
  name        = "clubforge-v4"
  type        = "ipv4"
  location    = var.location
  auto_delete = false
  labels      = local.labels
}

resource "hcloud_primary_ip" "v6" {
  name        = "clubforge-v6"
  type        = "ipv6"
  location    = var.location
  auto_delete = false
  labels      = local.labels
}

resource "hcloud_firewall" "clubforge" {
  name   = "clubforge"
  labels = local.labels

  rule {
    description = "SSH"
    direction   = "in"
    protocol    = "tcp"
    port        = "22"
    source_ips  = var.ssh_allowed_cidrs
  }
  rule {
    description = "HTTP (Zertifikat, Weiterleitung auf HTTPS)"
    direction   = "in"
    protocol    = "tcp"
    port        = "80"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
  rule {
    description = "HTTPS"
    direction   = "in"
    protocol    = "tcp"
    port        = "443"
    source_ips  = ["0.0.0.0/0", "::/0"]
  }
}

resource "hcloud_server" "clubforge" {
  name         = "clubforge"
  server_type  = var.server_type
  image        = var.image
  location     = var.location
  ssh_keys     = [hcloud_ssh_key.admin.id]
  firewall_ids = [hcloud_firewall.clubforge.id]
  backups      = var.server_backups
  user_data    = local.user_data
  labels       = local.labels

  public_net {
    ipv4_enabled = true
    ipv4         = hcloud_primary_ip.v4.id
    ipv6_enabled = true
    ipv6         = hcloud_primary_ip.v6.id
  }

  # Änderungen an user_data, Schlüsseln und Image betreffen nur Neubauten; ein laufender Server wird nicht ersetzt
  lifecycle {
    ignore_changes = [user_data, ssh_keys, image]
  }
}

resource "hcloud_volume" "data" {
  count     = var.volume_size_gb > 0 ? 1 : 0
  name      = "clubforge-data"
  size      = var.volume_size_gb
  server_id = hcloud_server.clubforge.id
  automount = true
  format    = "ext4"
  labels    = local.labels
}

# Optional: DNS-Einträge in Hetzner DNS (die Zone muss im Projekt vorhanden sein)
locals {
  dns_names = var.dns_zone == "" ? {} : {
    for h in local.hosts :
    h => trimsuffix(h, ".${var.dns_zone}")
  }
}

# Nur A-Einträge: ein falscher AAAA-Eintrag würde das Zertifikat verhindern (siehe docs/betrieb/dns.md)
resource "hcloud_zone_rrset" "a" {
  for_each = local.dns_names
  zone     = var.dns_zone
  name     = each.value
  type     = "A"
  ttl      = 300
  records  = [{ value = hcloud_primary_ip.v4.ip_address }]
}
