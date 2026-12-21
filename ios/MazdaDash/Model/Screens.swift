import Foundation

// What each screen shows, as `mobile/native/screens.ts` makes it: the texts are ready to show, in the reader's
// language and units. Change both together; the tests decode every screen of every demo car.

/// The language and the units figures are shown in.
struct Reader: Codable, Hashable, Sendable {
  var lang: String
  var units: Units
}

struct Units: Codable, Hashable, Sendable {
  enum Pressure: String, Codable, CaseIterable, Sendable { case kPa, bar, psi }
  enum Consumption: String, Codable, CaseIterable, Sendable {
    case litres = "l/100km"
    case kmPerLitre = "km/l"
    case mpgUK = "mpg-uk"
    case mpgUS = "mpg-us"
  }
  enum Distance: String, Codable, CaseIterable, Sendable { case km, mi }
  var pressure = Pressure.kPa
  var consumption = Consumption.litres
  var distance = Distance.km
}

/// A preset, or the days given. Days are `YYYY-MM-DD`.
struct Period: Codable, Hashable, Sendable {
  var preset: String?
  var from: String?
  var to: String?
  static let all = Period(preset: "all")
}

enum Tone: String, Decodable, Sendable { case bad, warn, ok, info, neutral }

struct CarInfo: Decodable, Hashable, Sendable {
  let id: String
  let name: String
  let short: String
  let profile: CarProfile
  let tag: String?
}

struct Notice: Decodable, Identifiable, Sendable {
  let id: String
  let tone: Tone
  let title: String
  let detail: String?
}

struct Figure: Decodable, Identifiable, Sendable {
  let id: String
  let label: String
  let value: String
  let unit: String?
  let sub: String?
  let alert: Bool
  let fraction: Double?
}

struct Chart: Decodable, Sendable {
  struct Point: Decodable, Identifiable, Sendable {
    let t: Double
    let v: Double?
    var id: Double { t }
    var date: Date { Date(timeIntervalSince1970: t / 1000) }
  }
  let title: String
  let hint: String
  let unit: String
  let points: [Point]
}

struct PeriodShown: Decodable, Sendable {
  struct Choice: Decodable, Identifiable, Sendable {
    let id: String
    let label: String
  }
  let choices: [Choice]
  let preset: String?
  let label: String
  let days: String
  let from, to, first, last: String?
  let empty: String?
}

struct OverviewScreen: Decodable, Sendable {
  struct Tires: Decodable, Sendable {
    struct Wheel: Decodable, Identifiable, Sendable {
      let id, name, value: String
      let low: Bool
    }
    let title, unit: String
    let wheels: [Wheel]
    let note: String?
    let stale: Bool
  }
  struct Ahead: Decodable, Sendable {
    let title: String
    let lines, notes: [String]
  }
  struct Charts: Decodable, Sendable { let distance, economy: Chart? }
  let car: CarInfo
  let subtitle: String
  let source: String?
  let period: PeriodShown?
  let odometer: Figure?
  let notices: [Notice]
  let figures: [Figure]
  let tires: Tires?
  let ahead: Ahead?
  let charts: Charts
  let alertsNew: Int
}

struct CardScreen: Decodable, Sendable {
  let car: CarInfo
  let notices: [Notice]
  let stale: String?
  let odometer: Figure?
  let figures: [Figure]
  let note: String?
}

enum PartState: String, Decodable, Sendable { case ok, attention, open, unknown, absent }

struct CarScreen: Decodable, Sendable {
  struct Part: Decodable, Identifiable, Sendable {
    struct Badge: Decodable, Sendable {
      let tone: Tone
      let text: String
    }
    let id, name, value: String
    let state: PartState
    let badge: Badge?
    let alerts: String?
    let notes: [String]
  }
  struct Group: Decodable, Identifiable, Sendable {
    let title: String
    let parts: [Part]
    var id: String { title }
  }
  struct Reports: Decodable, Sendable {
    let total, index: Int
    let text: String
    let looking: String?
  }
  let car: CarInfo
  let headline: String
  let asOf: String?
  let groups: [Group]
  let notes: [String]
  let reports: Reports

  var parts: [Part] { groups.flatMap(\.parts) }
}

/// What the car screen is asked for: the period, and a status report of it (nil: the newest).
struct CarRequest: Encodable, Sendable {
  let preset, from, to: String?
  let index: Int?
  init(_ period: Period, index: Int?) { (preset, from, to, self.index) = (period.preset, period.from, period.to, index) }
  // nil is written as null: the engine tells "no preset" from "not said"
  func encode(to encoder: any Encoder) throws {
    var out = encoder.container(keyedBy: CodingKeys.self)
    try out.encode(preset, forKey: .preset)
    try out.encode(from, forKey: .from)
    try out.encode(to, forKey: .to)
    try out.encode(index, forKey: .index)
  }
  private enum CodingKeys: String, CodingKey { case preset, from, to, index }
}

/// The car in 3D, as `mobile/native/model3d.ts` describes it. Metres; the front at +x, up +y, the car's right at +z.
struct CarShape: Decodable, Sendable {
  enum Role: String, Decodable, Sendable { case body, glass, hub, trim, lamp, panel, tire }
  struct Opening: Decodable, Sendable {
    let axis: SIMD3<Float>
    let angle: Float
  }
  struct Part: Decodable, Sendable {
    let id: String
    let hinge: SIMD3<Float>
    let open: Opening?
  }
  struct Piece: Decodable, Sendable {
    let role: Role
    let state: Bool
    let part: String?
    let vertexStart, vertexCount, indexStart, indexCount: Int
  }
  struct Anchor: Decodable, Sendable {
    let id: String
    let at: SIMD3<Float>
    let normal: SIMD3<Float>?
  }
  let own: Bool
  let parts: [Part]
  let pieces: [Piece]
  let anchors: [Anchor]
  let centre: SIMD3<Float>
  let radius: Float
}

/// What a car was before its pack was replaced.
struct Before: Codable, Sendable {
  let last_reading_at: String?
  let odometer_km: Double?
  let alerts_new, active_faults, trips: Int
}

/// The part of a pack's manifest the app itself needs.
struct Manifest: Codable, Hashable, Sendable {
  struct Model: Codable, Hashable, Sendable {
    let id, name: String
    /// the pack holds the owner's own 3D model
    var mesh: Bool?
    /// M93: what Compare needs of another car
    var hidden_pages: [String]?
    var data_source: String?
  }
  let model: Model
  let created_at: String
  let first_data_day, last_data_day: String?
}

// MARK: - the daily pages (M89): sections of blocks, as `mobile/native/blocks.ts` writes them

/** Another page of the app; `arg` is what it is about. */
struct PageLink: Decodable, Hashable, Sendable {
  let page: String
  let arg: String?
}

/// One value of a page's state, to set.
struct StateChange: Decodable, Hashable, Sendable {
  let name: String
  let value: String
}

struct BlockRow: Decodable, Identifiable, Sendable {
  struct Badge: Decodable, Sendable {
    let tone: Tone
    let text: String
  }
  let id: String
  let title: String
  let value: String?
  let lines: [String]?
  let badge: Badge?
  let tone: Tone?
  let mono: Bool?
  let selected: Bool?
  let link: PageLink?
  let set: StateChange?
}

struct ChartSeries: Decodable, Sendable {
  struct Point: Decodable, Sendable {
    let t: Double?
    let label: String?
    let v: Double?
  }
  let name: String
  let ink: String
  let points: [Point]
}

enum Block: Decodable, Sendable {
  struct Chip: Decodable, Sendable {
    let text: String
    let ink: String?
    let set: StateChange?
  }
  struct Option: Decodable, Identifiable, Sendable {
    let id, label: String
  }
  struct ChartBlock: Decodable, Sendable {
    let kind, x, unit: String
    let xUnit: String?
    let stacked, fromZero, daysOpen: Bool?
    let series: [ChartSeries]
  }

  case text(String, muted: Bool, tone: Tone?)
  case rows([BlockRow])
  case chart(ChartBlock)
  case chips([Chip])
  case choice(name: String, label: String, options: [Option], selected: String)
  case toggle(name: String, label: String, on: Bool, whenOn: String, whenOff: String)
  case figures([Figure])
  case metric(Metric)
  case pager(text: String, name: String, previous: String?, next: String?)

  /// A stat tile (M93).
  struct Figure: Decodable, Hashable, Sendable {
    let label, value: String
    let unit, sub: String?
    let tone: Tone?
  }
  /// A Trends card (M93).
  struct Metric: Decodable, Sendable {
    struct Change: Decodable, Sendable {
      let text: String
      let tone: Tone
    }
    struct Bar: Decodable, Sendable {
      let label: String
      let v: Double?
      let last, partial: Bool
    }
    let label: String
    let value: String?
    let unit: String
    let sub: String?
    let change: Change?
    let bars: [Bar]
  }

  private enum Keys: String, CodingKey { case type, text, muted, tone, rows, chips, name, label, options, selected, on, previous, next, whenOn, whenOff, figures }

  init(from decoder: any Decoder) throws {
    let c = try decoder.container(keyedBy: Keys.self)
    switch try c.decode(String.self, forKey: .type) {
    case "text":
      self = .text(
        try c.decode(String.self, forKey: .text), muted: try c.decodeIfPresent(Bool.self, forKey: .muted) ?? false,
        tone: try c.decodeIfPresent(Tone.self, forKey: .tone))
    case "rows": self = .rows(try c.decode([BlockRow].self, forKey: .rows))
    case "chart": self = .chart(try ChartBlock(from: decoder))
    case "chips": self = .chips(try c.decode([Chip].self, forKey: .chips))
    case "choice":
      self = .choice(
        name: try c.decode(String.self, forKey: .name), label: try c.decode(String.self, forKey: .label),
        options: try c.decode([Option].self, forKey: .options), selected: try c.decode(String.self, forKey: .selected))
    case "toggle":
      self = .toggle(
        name: try c.decode(String.self, forKey: .name), label: try c.decode(String.self, forKey: .label), on: try c.decode(Bool.self, forKey: .on),
        whenOn: try c.decodeIfPresent(String.self, forKey: .whenOn) ?? "", whenOff: try c.decodeIfPresent(String.self, forKey: .whenOff) ?? "true")
    case "figures": self = .figures(try c.decode([Figure].self, forKey: .figures))
    case "metric": self = .metric(try Metric(from: decoder))
    case "pager":
      self = .pager(
        text: try c.decode(String.self, forKey: .text), name: try c.decode(String.self, forKey: .name),
        previous: try c.decodeIfPresent(String.self, forKey: .previous), next: try c.decodeIfPresent(String.self, forKey: .next))
    case let other: throw DecodingError.dataCorruptedError(forKey: .type, in: c, debugDescription: "no block \(other)")
    }
  }
}

struct PageSection: Decodable, Identifiable, Sendable {
  let id: String
  let title: String?
  let hint: String?
  let blocks: [Block]
  let notes: [String]?
}

struct FaultPage: Decodable, Sendable {
  let title: String
  let sections: [PageSection]
}

struct AlertsPage: Decodable, Sendable {
  struct Item: Decodable, Identifiable, Sendable {
    let id: Int
    let tone: Tone
    let severity, title: String
    let detail: String?
    let meta: String
    let link: PageLink?
    let open: Bool
  }
  struct Tab: Decodable, Identifiable, Sendable {
    let id, label: String
  }
  let tabs: [Tab]
  let tab: String
  let part: String?
  let items: [Item]
  let empty: String
  let notes: [String]
}

struct DayPage: Decodable, Sendable {
  struct Step: Decodable, Sendable {
    let day, label: String
  }
  let day: String?
  let title: String
  let zone: String?
  let previous, next: Step?
  let first, last: String?
  let summary: String?
  let rows: [BlockRow]
  let empty: String?
  let notes: [String]
}

/// What a page is asked for: the period, and the page's own state (`set` by its blocks).
struct PageRequest: Encodable, Sendable {
  let period: Period
  let state: [String: String]
  /// Compare's other cars (M93)
  var others: [OtherCar]?
  func encode(to encoder: any Encoder) throws {
    var out = encoder.container(keyedBy: AnyKey.self)
    if let others { try out.encode(others, forKey: AnyKey("others")) }
    try out.encode(period.preset, forKey: AnyKey("preset"))
    try out.encode(period.from, forKey: AnyKey("from"))
    try out.encode(period.to, forKey: AnyKey("to"))
    for (name, value) in state { try out.encode(value, forKey: AnyKey(name)) }
  }
}

private struct AnyKey: CodingKey {
  let stringValue: String
  var intValue: Int? { nil }
  init(_ text: String) { stringValue = text }
  init?(stringValue: String) { self.stringValue = stringValue }
  init?(intValue: Int) { nil }
}

/// Another car, as Compare needs it: its monthly figures over all its data, from the garage's engine (M93).
struct OtherCar: Encodable, Sendable {
  let id, name: String
  let data_source: String?
  let hidden_pages: [String]
  let monthly: JSONValue
}

/// Any JSON, carried as it is.
enum JSONValue: Codable, Sendable {
  case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])

  init(from decoder: any Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let v = try? c.decode(Bool.self) { self = .bool(v) }
    else if let v = try? c.decode(Double.self) { self = .number(v) }
    else if let v = try? c.decode(String.self) { self = .string(v) }
    else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
    else { self = .object(try c.decode([String: JSONValue].self)) }
  }

  func encode(to encoder: any Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .null: try c.encodeNil()
    case .bool(let v): try c.encode(v)
    case .number(let v): try c.encode(v)
    case .string(let v): try c.encode(v)
    case .array(let v): try c.encode(v)
    case .object(let v): try c.encode(v)
    }
  }
}

/// The workshop report (M93): its sections, and what the PDF carries above and below them.
struct ReportScreen: Decodable, Sendable {
  let title, made: String
  let sections: [PageSection]
  let footer: [String]
}
