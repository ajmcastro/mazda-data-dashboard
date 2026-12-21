import Foundation

/// The entries written on this device or sent from the watch (M92), kept in Application Support until the owner
/// deletes them. Shared with the Mac as one file; the Mac adds each entry once.
struct NotesStore {
  let folder: URL

  private var file: URL { folder.appending(path: "notes.json") }

  func load() -> [Note] {
    (try? JSONDecoder().decode([Note].self, from: Data(contentsOf: file))) ?? []
  }

  func save(_ notes: [Note]) throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try JSONEncoder().encode(notes).write(to: file, options: [.atomic, .completeFileProtection])
  }

  /// The file to send to the Mac: every entry, `mazda-notes-<day>.json`, made again whenever the entries change.
  func exportFile(_ notes: [Note]) throws -> URL {
    struct File: Encodable {
      let format = 1
      let app = "Mazda Data"
      let made_at: String
      let entries: [Note]
    }
    let url = FileManager.default.temporaryDirectory.appending(path: "mazda-notes-\(Note.day()).json")
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(File(made_at: Note.now(), entries: notes)).write(to: url, options: .atomic)
    return url
  }
}

/// The entries in words, as the shared code tells them (notes.ts).
struct NotesList: Decodable, Sendable {
  struct Row: Decodable, Hashable, Identifiable, Sendable {
    let id, car, title, detail, made: String
    let problems: [String]
    let onMac: Bool?
  }
  let rows: [Row]
  let toSend: Int
  let note: String
}

/// What a form offers for the car on screen.
struct NoteForm: Decodable, Sendable {
  struct Car: Decodable, Sendable {
    let id, name: String
  }
  let car: Car
  let currency: String?
  let currencyNote: String?
  let kinds: [NoteKinds.Kind]
  let odometer: Double?
  let distanceUnit: String
  let kmPerUnit: Double
}
