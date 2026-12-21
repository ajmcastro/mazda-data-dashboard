import Foundation

/// A fill-up or a service note written on this iPhone, iPad or watch (M92), as the notes file carries it to the Mac
/// (`make import-notes`; format 1). No VIN: the car is its model id.
struct Note: Codable, Hashable, Identifiable, Sendable {
  enum Kind: String, Codable, Sendable { case fillUp = "fill_up", service }

  var id = UUID().uuidString
  var car: String
  var kind: Kind
  /// the day, YYYY-MM-DD
  var date: String
  var paid: Double?
  var litres: Double?
  var currency: String?
  var serviceKind: String?
  var note: String?
  var odometerKm: Double?
  var madeOn: String
  var madeAt: String

  enum CodingKeys: String, CodingKey {
    case id, car, kind, date, paid, litres, currency, note
    case serviceKind = "service_kind", odometerKm = "odometer_km", madeOn = "made_on", madeAt = "made_at"
  }

  /// The device's own day, as the forms give it.
  static func day(_ date: Date = .now) -> String {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = .current
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: date)
  }

  static func now() -> String { Date.now.formatted(.iso8601) }
}

/// What the forms offer for a car: its fuel currency on the Mac and the kinds of service, worded.
struct NoteKinds: Codable, Hashable, Sendable {
  struct Kind: Codable, Hashable, Sendable {
    let id, label: String
  }
  let currency: String?
  let kinds: [Kind]
}
