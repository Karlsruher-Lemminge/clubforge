import ExpoModulesCore

/// Das Attribut hängt an der Datei, nicht am Namen: SQLite legt `-wal` und `-shm` neu an, sie hätten es dann nicht mehr. Am
/// Ordner gilt es für alles darin; die einzelnen Dateien sind für Datenbanken gedacht, die schon woanders liegen.
public class NoBackupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("NoBackup")

    Function("excludeFolder") { (path: String) -> Bool in
      let url = URL(fileURLWithPath: path, isDirectory: true)
      try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
      return Self.exclude(url)
    }
    Function("excludeFiles") { (folder: String, part: String) -> Int in
      let url = URL(fileURLWithPath: folder, isDirectory: true)
      let names = (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? []
      return names.filter { $0.contains(part) && Self.exclude(url.appendingPathComponent($0)) }.count
    }
  }

  private static func exclude(_ file: URL) -> Bool {
    var url = file
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    return (try? url.setResourceValues(values)) != nil
  }
}
