provider "aws" {
  region = var.region

  default_tags {
    tags = { app = "clubforge" }
  }
}

locals {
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
  })
}

# Ubuntu 24.04 LTS von Canonical (aktuelle AMI-ID über den öffentlichen SSM-Parameter)
data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/${var.architecture}/hvm/ebs-gp3/ami-id"
}

data "aws_vpc" "default" {
  default = true
}

resource "aws_key_pair" "admin" {
  key_name   = "clubforge-admin"
  public_key = var.ssh_public_key
}

resource "aws_security_group" "clubforge" {
  name        = "clubforge"
  description = "clubforge: SSH, HTTP, HTTPS"
  vpc_id      = data.aws_vpc.default.id

  ingress {
    description = "SSH"
    from_port   = 22
    to_port     = 22
    protocol    = "tcp"
    cidr_blocks = var.ssh_allowed_cidrs
  }
  ingress {
    description      = "HTTP (Zertifikat, Weiterleitung auf HTTPS)"
    from_port        = 80
    to_port          = 80
    protocol         = "tcp"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
  ingress {
    description      = "HTTPS"
    from_port        = 443
    to_port          = 443
    protocol         = "tcp"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
  egress {
    description      = "alles ausgehend"
    from_port        = 0
    to_port          = 0
    protocol         = "-1"
    cidr_blocks      = ["0.0.0.0/0"]
    ipv6_cidr_blocks = ["::/0"]
  }
}

resource "aws_instance" "clubforge" {
  ami                    = data.aws_ssm_parameter.ubuntu.value
  instance_type          = var.instance_type
  key_name               = aws_key_pair.admin.key_name
  vpc_security_group_ids = [aws_security_group.clubforge.id]
  user_data              = local.user_data

  # IMDSv2 erzwingen
  metadata_options {
    http_tokens = "required"
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.disk_size_gb
    encrypted   = true
  }

  tags = { Name = "clubforge" }

  # Änderungen an user_data und AMI betreffen nur Neubauten; ein laufender Server wird nicht ersetzt
  lifecycle {
    ignore_changes = [ami, user_data]
  }
}

# Feste öffentliche Adresse, damit die DNS-Einträge einen Neustart überleben
resource "aws_eip" "clubforge" {
  domain = "vpc"
  tags   = { Name = "clubforge" }
}

resource "aws_eip_association" "clubforge" {
  instance_id   = aws_instance.clubforge.id
  allocation_id = aws_eip.clubforge.id
}
