import UIKit
import UniformTypeIdentifiers

/// Nimmt Geteiltes an (F-CHAT-12), legt es in die App-Gruppe und holt die App nach vorn. Ausgewählt und gesendet wird dort.
/// Dateien gehen als Kopie von Platte zu Platte: Eine Extension hat nur etwa 120 MB Speicher.
/// Format wie `ShareMeta` in packages/core/src/share.ts.
final class ShareViewController: UIViewController {
  private static let maxFiles = 10
  private static let maxBytes = 1024 * 1024 * 1024
  private static let maxText = 200_000

  private struct Meta: Encodable {
    var id: String
    var at: Int
    var title = ""
    var text = ""
    var url = ""
    var files: [Item] = []
  }

  private struct Item: Encodable {
    var name = ""
    var type = ""
    var size = 0
    var stored = false
    var file: String?
  }

  private let english = Locale.preferredLanguages.first?.hasPrefix("en") ?? false
  private let label = UILabel()
  private let button = UIButton(type: .system)
  private let spinner = UIActivityIndicatorView(style: .large)
  private var work: Task<Void, Never>?

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    label.font = .preferredFont(forTextStyle: .body)
    label.adjustsFontForContentSizeCategory = true
    label.numberOfLines = 0
    label.textAlignment = .center
    button.titleLabel?.font = .preferredFont(forTextStyle: .headline)
    button.setTitle(english ? "Cancel" : "Abbrechen", for: .normal)
    button.addTarget(self, action: #selector(close), for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [spinner, label, button])
    stack.axis = .vertical
    stack.spacing = 20
    stack.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(stack)
    NSLayoutConstraint.activate([
      stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      stack.leadingAnchor.constraint(equalTo: view.layoutMarginsGuide.leadingAnchor, constant: 16),
      stack.trailingAnchor.constraint(equalTo: view.layoutMarginsGuide.trailingAnchor, constant: -16),
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])
    spinner.startAnimating()
    work = Task { [weak self] in await self?.run() }
  }

  @objc private func close() {
    work?.cancel()
    extensionContext?.completeRequest(returningItems: nil)
  }

  private func run() async {
    let saved = (try? await take()) ?? false
    if Task.isCancelled { return }
    if saved, await openApp() { return close() }
    // Das System ließ die App nicht öffnen: Der Inhalt wartet dort, bis jemand sie selbst öffnet
    spinner.stopAnimating()
    let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "clubforge"
    if saved {
      label.text = english ? "Now open \(app) and choose the chat there." : "Öffne jetzt \(app) und wähle dort den Chat."
    } else {
      label.text = english ? "This could not be imported." : "Das ließ sich nicht übernehmen."
    }
    button.setTitle(english ? "Close" : "Schließen", for: .normal)
    UIAccessibility.post(notification: .screenChanged, argument: label)
  }

  /// `UIApplication.shared` gibt es in Extensions nicht, über die Kette der Responder ist die Anwendung aber erreichbar.
  private func openApp() async -> Bool {
    guard let url = URL(string: "org.clubforge.app://share") else { return false }
    var responder: UIResponder? = self
    while let current = responder {
      if let app = current as? UIApplication { return await app.open(url, options: [:]) }
      responder = current.next
    }
    return false
  }

  private func take() async throws -> Bool {
    guard let group = Bundle.main.object(forInfoDictionaryKey: "CFShareGroup") as? String,
      let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
    else { return false }
    let inbox = container.appendingPathComponent("Library/Caches/share-inbox", isDirectory: true)
    var meta = Meta(id: UUID().uuidString.lowercased(), at: Int(Date().timeIntervalSince1970 * 1000))
    let tmp = inbox.appendingPathComponent("\(meta.at)-\(meta.id).tmp", isDirectory: true)
    try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmp) }

    for item in (extensionContext?.inputItems ?? []).compactMap({ $0 as? NSExtensionItem }) {
      if meta.title.isEmpty { meta.title = item.attributedTitle?.string ?? "" }
      if meta.text.isEmpty { meta.text = item.attributedContentText?.string ?? "" }
      for provider in item.attachments ?? [] {
        try Task.checkCancellation()
        let isFile = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          if let url = try? await provider.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL { meta.url = url.absoluteString }
        } else if !isFile, provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          let text = try? await provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) as? String
          if let text, !meta.text.contains(text) { meta.text += (meta.text.isEmpty ? "" : "\n") + text }
        } else {
          meta.files.append(await copy(provider, index: meta.files.count, to: tmp))
        }
      }
    }
    meta.title = String(meta.title.prefix(Self.maxText))
    meta.text = String(meta.text.prefix(Self.maxText))
    if meta.files.isEmpty, meta.text.isEmpty, meta.url.isEmpty { return false }
    try JSONEncoder().encode(meta).write(to: tmp.appendingPathComponent("meta.json"))
    try Task.checkCancellation()
    // Erst fertig umbenennen: Die App sieht nie einen halben Vorgang
    try FileManager.default.moveItem(at: tmp, to: inbox.appendingPathComponent(meta.id, isDirectory: true))
    return true
  }

  private func copy(_ provider: NSItemProvider, index: Int, to dir: URL) async -> Item {
    let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }.filter { !$0.conforms(to: .url) }
    let type = types.first { $0.conforms(to: .data) } ?? types.first ?? .data
    var item = Item(name: provider.suggestedName ?? "", type: type.preferredMIMEType ?? "")
    guard index < Self.maxFiles else { return item }
    let empty = item
    return await withCheckedContinuation { done in
      // Die Datei gibt es nur, bis dieser Block endet
      provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
        guard let url else { return done.resume(returning: empty) }
        let ext = url.pathExtension.lowercased()
        if item.name.isEmpty { item.name = url.lastPathComponent }
        // Der Name wird nur angezeigt; auf der Platte zählt die laufende Nummer
        if !ext.isEmpty, !item.name.lowercased().hasSuffix(".\(ext)") { item.name += ".\(ext)" }
        if let mime = UTType(filenameExtension: ext)?.preferredMIMEType { item.type = mime }
        item.size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard item.size <= Self.maxBytes else { return done.resume(returning: item) }
        let safe = ext.range(of: "^[a-z0-9]{1,8}$", options: .regularExpression) != nil
        let file = safe ? "\(index).\(ext)" : "\(index)"
        do {
          try FileManager.default.copyItem(at: url, to: dir.appendingPathComponent(file))
          item.file = file
          item.stored = true
        } catch {
          // Kein Platz: Die Seite nennt die Datei und sagt, dass sie nicht übernommen wurde
        }
        done.resume(returning: item)
      }
    }
  }
}
