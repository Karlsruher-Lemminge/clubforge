output "ipv4" {
  description = "Öffentliche IPv4-Adresse: A-Einträge der drei Namen darauf setzen"
  value       = hcloud_server.clubforge.ipv4_address
}

output "ipv6" {
  description = "Öffentliche IPv6-Adresse (AAAA-Einträge nur setzen, wenn ihr sie wollt; falsche AAAA-Einträge verhindern das Zertifikat)"
  value       = hcloud_server.clubforge.ipv6_address
}

output "dns_records" {
  description = "Einzutragende DNS-Einträge (falls dns_zone leer ist)"
  value = [
    "${var.app_host}.   A  ${hcloud_server.clubforge.ipv4_address}",
    "${var.sync_host}.  A  ${hcloud_server.clubforge.ipv4_address}",
    "${var.login_host}. A  ${hcloud_server.clubforge.ipv4_address}",
  ]
}

output "ssh" {
  description = "Zugang zum Server"
  value       = "ssh root@${hcloud_server.clubforge.ipv4_address}"
}

output "installationsprotokoll" {
  description = "Fortschritt der Installation ansehen"
  value       = "ssh root@${hcloud_server.clubforge.ipv4_address} tail -f /var/log/clubforge-install.log"
}

output "volume_mount" {
  description = "Einhängepunkt des Zusatz-Volumes (falls angelegt)"
  value       = length(hcloud_volume.data) > 0 ? "/mnt/HC_Volume_${hcloud_volume.data[0].id}" : null
}

output "naechste_schritte" {
  value = <<-EOT
    1. DNS: ${var.dns_zone == "" ? "A-Einträge für ${var.app_host}, ${var.sync_host}, ${var.login_host} auf ${hcloud_server.clubforge.ipv4_address} setzen (siehe dns_records)." : "wurde von OpenTofu gesetzt."}
    2. Die Installation startet beim ersten Boot und bricht bei fehlendem DNS ab; dann auf dem Server erneut starten:
       ssh root@${hcloud_server.clubforge.ipv4_address} /root/clubforge-install.sh
    3. Erste Admin-Person: ssh root@${hcloud_server.clubforge.ipv4_address} sudo -u clubforge /opt/clubforge/deploy/admin.sh <e-mail> <vorname> <nachname>
    4. Backup-Schlüssel aus /root/clubforge-backup-key.txt in den Passwortmanager übernehmen und die Datei löschen (außer age_recipient war gesetzt).
  EOT
}
