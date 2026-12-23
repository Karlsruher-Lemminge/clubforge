// swift-tools-version:5.9
// Nur für die Tests auf dem Mac (`swift test`); die App baut dieselben Dateien über ios/PushCrypto.podspec und das
// Config-Plugin (Notification Service Extension).
import PackageDescription

let package = Package(
  name: "PushCryptoShared",
  platforms: [.macOS(.v13), .iOS(.v16)],
  targets: [
    .target(name: "PushCryptoShared", path: "ios/Shared"),
    .testTarget(name: "PushCryptoSharedTests", dependencies: ["PushCryptoShared"], path: "ios/Tests"),
  ]
)
