Pod::Spec.new do |s|
  s.name           = 'PushCrypto'
  s.version        = '1.0.0'
  s.summary        = 'Schlüssel und Entschlüsselung für Mitteilungen von clubforge'
  s.license        = 'AGPL-3.0-or-later'
  s.author         = 'clubforge'
  s.homepage       = 'https://clubforge.org'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  # Extension/ gehört zur Notification Service Extension (Config-Plugin), Tests/ zu Package.swift
  s.source_files = 'PushCryptoModule.swift', 'Shared/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
