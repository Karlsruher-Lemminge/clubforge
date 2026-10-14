output "ipv4" {
  description = "Öffentliche IPv4-Adresse (Elastic IP): A-Einträge der drei Namen darauf setzen"
  value       = aws_eip.clubforge.public_ip
}

output "dns_records" {
  description = "Einzutragende DNS-Einträge"
  value = [
    "${var.app_host}.   A  ${aws_eip.clubforge.public_ip}",
    "${var.sync_host}.  A  ${aws_eip.clubforge.public_ip}",
    "${var.login_host}. A  ${aws_eip.clubforge.public_ip}",
  ]
}

output "ssh" {
  description = "Zugang zum Server (Benutzer ubuntu, dann sudo -i)"
  value       = "ssh ubuntu@${aws_eip.clubforge.public_ip}"
}

output "installationsprotokoll" {
  description = "Fortschritt der Installation ansehen"
  value       = "ssh ubuntu@${aws_eip.clubforge.public_ip} sudo tail -f /var/log/clubforge-install.log"
}

output "naechste_schritte" {
  value = <<-EOT
    1. DNS: A-Einträge für ${var.app_host}, ${var.sync_host}, ${var.login_host} auf ${aws_eip.clubforge.public_ip} setzen (siehe dns_records).
    2. Die Installation startet beim ersten Boot und bricht bei fehlendem DNS ab; dann auf dem Server erneut starten:
       ssh ubuntu@${aws_eip.clubforge.public_ip} sudo /root/clubforge-install.sh
    3. Erste Admin-Person: ${var.admin_first == "" ? "anlegen (siehe unten)" : "wurde angelegt; Zugangsdaten stehen auf dem Server in /root/clubforge-erste-anmeldung.txt (weitergeben, Datei löschen)"}. Manuell: ssh ubuntu@${aws_eip.clubforge.public_ip} sudo -u clubforge /opt/clubforge/deploy/admin.sh <e-mail> <vorname> <nachname>
    4. Backup-Schlüssel aus /root/clubforge-backup-key.txt in den Passwortmanager übernehmen und die Datei löschen (außer age_recipient war gesetzt).
  EOT
}
