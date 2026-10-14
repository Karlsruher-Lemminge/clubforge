output "ipv4" {
  description = "Öffentliche IPv4-Adresse (statische Adresse): A-Einträge der drei Namen darauf setzen"
  value       = google_compute_address.clubforge.address
}

output "dns_records" {
  description = "Einzutragende DNS-Einträge"
  value = [
    "${var.app_host}.   A  ${google_compute_address.clubforge.address}",
    "${var.sync_host}.  A  ${google_compute_address.clubforge.address}",
    "${var.login_host}. A  ${google_compute_address.clubforge.address}",
  ]
}

output "ssh" {
  description = "Zugang zum Server (danach sudo -i)"
  value       = "ssh ${var.ssh_user}@${google_compute_address.clubforge.address}"
}

output "installationsprotokoll" {
  description = "Fortschritt der Installation ansehen"
  value       = "ssh ${var.ssh_user}@${google_compute_address.clubforge.address} sudo tail -f /var/log/clubforge-install.log"
}

output "naechste_schritte" {
  value = <<-EOT
    1. DNS: A-Einträge für ${var.app_host}, ${var.sync_host}, ${var.login_host} auf ${google_compute_address.clubforge.address} setzen (siehe dns_records).
    2. Die Installation startet beim ersten Boot und bricht bei fehlendem DNS ab; dann auf dem Server erneut starten:
       ssh ${var.ssh_user}@${google_compute_address.clubforge.address} sudo /root/clubforge-install.sh
    3. Erste Admin-Person: ${var.admin_first == "" ? "anlegen (siehe unten)" : "wurde angelegt; Zugangsdaten stehen auf dem Server in /root/clubforge-erste-anmeldung.txt (weitergeben, Datei löschen)"}. Manuell: ssh ${var.ssh_user}@${google_compute_address.clubforge.address} sudo -u clubforge /opt/clubforge/deploy/admin.sh <e-mail> <vorname> <nachname>
    4. Backup-Schlüssel aus /root/clubforge-backup-key.txt in den Passwortmanager übernehmen und die Datei löschen (außer age_recipient war gesetzt).
  EOT
}
