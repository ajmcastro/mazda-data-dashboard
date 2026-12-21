import Foundation

// What the app's widgets, Siri and Shortcuts know of each car (PLAN.md M90): the summaries the app writes whenever it has a
// car's data loaded (`mobile/native/summary.ts`). They never run the engine. No VIN is in them.

struct CarSummary: Codable, Hashable, Identifiable, Sendable {
  struct Car: Codable, Hashable, Sendable {
    let id, name, short: String
    let profile: CarProfile
  }
  struct AsOf: Codable, Hashable, Sendable {
    let day: String?
    let text: String
  }
  struct Figure: Codable, Hashable, Sendable {
    let value: String
    let unit: String
  }
  struct Fuel: Codable, Hashable, Sendable {
    let pct: Double?
    let value: String
    let sub: String?
  }
  struct Oil: Codable, Hashable, Sendable {
    let value, unit: String
    let when: String?
  }
  struct Tires: Codable, Hashable, Sendable {
    struct Wheel: Codable, Hashable, Sendable {
      let id, name, value: String
      let low: Bool
    }
    let unit: String
    let wheels: [Wheel]
  }
  struct Notice: Codable, Hashable, Sendable {
    let id, tone, title: String
  }
  /// A new alert, which the watch shows and acknowledges.
  struct Alert: Codable, Hashable, Identifiable, Sendable {
    let id: Int
    /// finds the alert again in a newer pack of the car
    let key: String?
    let tone, title: String
    let detail: String?
    let at: String
  }
  struct Drive: Codable, Hashable, Sendable {
    let title: String
    let detail: String?
    let when: String
  }
  struct Said: Codable, Hashable, Sendable {
    let status, oil: String
  }

  let car: Car
  let asOf: AsOf
  let stale: String?
  let odometer: Figure?
  let fuel: Fuel?
  let oil: Oil?
  let tires: Tires?
  var alertsNew: Int
  let faults: Int
  let attention: [Notice]
  var alerts: [Alert]
  let drive: Drive?
  /// what the watch's forms offer for this car (M92); absent in summaries written before
  let form: NoteKinds?
  let said: Said

  var id: String { car.id }
}

/// An acknowledgement made on the watch, on its way to the iPhone.
struct WatchAck: Codable, Hashable, Sendable {
  let car: String
  let id: Int
  let key: String?
}

/// The summaries of every car, and which one the app showed last, in the folder the app shares with its widgets (on
/// the watch: the folder the watch app shares with its complications).
struct SummaryShelf: Codable, Sendable {
  var cars: [CarSummary]
  var shown: String?

  /// The app group the app and its widgets share (`CarGroup` in both Info.plist files).
  static var folder: URL? {
    (Bundle.main.object(forInfoDictionaryKey: "CarGroup") as? String)
      .flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
  }

  static func read() -> SummaryShelf {
    guard let file = folder?.appending(path: "cars.json"), let data = try? Data(contentsOf: file),
      let shelf = try? JSONDecoder().decode(SummaryShelf.self, from: data)
    else { return SummaryShelf(cars: [], shown: nil) }
    return shelf
  }

  /// Readable while the device is locked once it was unlocked after starting: a Lock Screen widget needs that.
  func write() throws {
    guard let file = Self.folder?.appending(path: "cars.json") else { return }
    try JSONEncoder().encode(self).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /// The car asked for, or the one the app showed last, or the first.
  func car(_ id: String?) -> CarSummary? {
    cars.first { $0.id == id } ?? cars.first { $0.id == shown } ?? cars.first
  }
}
