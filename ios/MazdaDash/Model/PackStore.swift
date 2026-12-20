import Foundation

/// The data packs on this device, one per car: files the app alone can read, encrypted while the device is locked
/// and left out of its backups (a pack holds the car's VIN; the copy on the Mac is the real one).
struct PackStore: Sendable {
  struct Entry: Codable, Identifiable, Hashable, Sendable {
    var id: String { manifest.model.id }
    let manifest: Manifest
    /// The name of the imported file; nil for the demo data.
    let fileName: String?
    let importedAt: Date
    let bytes: Int
    var isDemo: Bool { fileName == nil }
  }

  let folder: URL

  init(folder: URL = .applicationSupportDirectory.appending(path: "Packs", directoryHint: .isDirectory)) {
    self.folder = folder
  }

  /// The stored packs, by car name. An entry whose file is gone is left out.
  func entries() -> [Entry] {
    guard let data = try? Data(contentsOf: index), let all = try? JSONDecoder().decode([Entry].self, from: data) else {
      return []
    }
    return all.filter { FileManager.default.fileExists(atPath: file($0.id).path(percentEncoded: false)) }
      .sorted { $0.manifest.model.name.localizedStandardCompare($1.manifest.model.name) == .orderedAscending }
  }

  func pack(_ id: String) throws -> Data { try Data(contentsOf: file(id)) }

  func save(_ pack: Data, as entry: Entry) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var folder = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    try pack.write(to: file(entry.id), options: [.atomic, .completeFileProtection])
    try write(entries().filter { $0.id != entry.id } + [entry])
  }

  /// Writes down again what a stored pack says about itself.
  func note(_ manifest: Manifest) throws {
    try write(entries().map { $0.id == manifest.model.id ? Entry(manifest: manifest, fileName: $0.fileName, importedAt: $0.importedAt, bytes: $0.bytes) : $0 })
  }

  func delete(_ id: String) throws {
    try write(entries().filter { $0.id != id })
    try? FileManager.default.removeItem(at: file(id))
  }

  private var index: URL { folder.appending(path: "packs.json") }

  /// The id comes from a file someone chose: only plain characters may become a file name.
  private func file(_ id: String) -> URL {
    let safe = id.map { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") ? $0 : "_" }
    return folder.appending(path: String(safe) + ".cx5pack")
  }

  private func write(_ entries: [Entry]) throws {
    try JSONEncoder().encode(entries).write(to: index, options: [.atomic, .completeFileProtection])
  }
}
