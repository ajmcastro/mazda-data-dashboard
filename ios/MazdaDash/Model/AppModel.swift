import CarEngine
import Foundation
import Observation
import WidgetKit

/// The app's state: which cars are on the device, which one is shown, for which days, and the screens made of it.
@MainActor @Observable
final class AppModel {
  enum Phase: Equatable {
    case starting, empty, ready
    /// The car could not be opened.
    case failed(String)
  }

  /// What an import brought, shown once.
  struct Imported: Identifiable {
    let id = UUID()
    let car: String
    let lines: [String]
  }

  private(set) var phase = Phase.starting
  private(set) var packs: [PackStore.Entry] = []
  private(set) var current: String?
  private(set) var overview: OverviewScreen?
  private(set) var carScreen: CarScreen?
  /// The car in 3D; nil while it is made, or when it could not be.
  private(set) var meshes: CarMeshes?
  /// The status report the Car page looks back at; nil: the newest.
  private(set) var reportIndex: Int?
  /// The page on screen. Only its 3D car exists: RealityKit stops drawing every 3D view of the app, AR included, when one is
  /// made in a page that is not shown (the hidden tab of a `TabView`).
  var page = Page.overview
  /// The car is shown through the camera.
  var inTheRoom = false {
    didSet { if inTheRoom { roomIsOpen = true } }
  }
  /// The camera's view is there until it has gone from the screen, a little longer than `inTheRoom` says.
  var roomIsOpen = false
  /// Only one 3D view may exist at a time: on the page on screen of the first window (M94), never while AR is open.
  func shows3D(on page: Page, in router: Router) -> Bool { router.page == page && windows.first == router.id && !roomIsOpen }
  /// The windows open now, oldest first (M94).
  var windows: [UUID] = []
  /// A link from outside a window (Siri, a widget): every window takes it.
  private(set) var request: (link: PageLink, n: Int)?
  private(set) var cards: [CardScreen] = []
  private(set) var garageNote = ""
  private(set) var importing = false
  var imported: Imported?
  var problem: String?

  private(set) var period: Period { didSet { remember(period, "period") } }
  var units: Units {
    didSet {
      remember(units, "units")
      redraw()
      Task { await makeCards() }
    }
  }

  /// Draw the owner's own 3D model when the pack has one (otherwise the built-in shape).
  var wantsOwnModel: Bool {
    didSet {
      remember(wantsOwnModel, "own-model")
      if let current { Task { await makeMeshes(current) } }
    }
  }
  var hasOwnModel: Bool { car?.manifest.model.mesh == true }

  /// Acknowledgements made on this device, per car: they outlast a new data pack of the car.
  static let acksFolder = URL.applicationSupportDirectory.appending(path: "Acknowledged", directoryHint: .isDirectory)
  private let engine: CarEngine
  /// All cars needs every car, one after the other, without taking away the one on screen.
  private let garageEngine: CarEngine
  /// Changes whenever what the pages show may have: another car, period, units, language, or an alert acknowledged.
  private(set) var version = 0
  /// What a page was asked to open (a day, a fault, a warning code), taken by the page.
  var opening: PageLink?
  private let store: PackStore
  private let defaults: UserDefaults
  private var cardsMade: CardsKey?
  private var work: Task<Void, Never>?
  private var looking: Task<Void, Never>?

  private struct CardsKey: Equatable {
    let packs: [PackStore.Entry]
    let reader: Reader
    let version: Int
    let reminders: Bool
  }
  private var garageTail: Task<Void, Never>?
  /// Counts acknowledgements: the cards and summaries count open alerts.
  private var acknowledged = 0

  init(store: PackStore = PackStore(), defaults: UserDefaults = .standard, acks: URL = AppModel.acksFolder) {
    engine = CarEngine(acks: acks)
    garageEngine = CarEngine(acks: acks)
    notesStore = NotesStore(folder: acks.deletingLastPathComponent().appending(path: "Notes"))
    self.store = store
    self.defaults = defaults
    func saved<T: Decodable>(_ key: String, _: T.Type = T.self) -> T? {
      defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(T.self, from: $0) }
    }
    period = saved("period") ?? .all
    units = saved("units") ?? Units()
    // `-page car` opens a page directly (screenshots)
    page = defaults.string(forKey: "page").flatMap(Page.init) ?? .overview
    wantsOwnModel = saved("own-model") ?? true
    remindersOn = defaults.bool(forKey: "reminders")
  }

  /// The language iOS shows the app in (Settings > Apps > Mazda Data > Language).
  var reader: Reader {
    let language = Bundle.main.preferredLocalizations.first ?? "en"
    return Reader(lang: language.hasPrefix("pt") ? "pt" : "en", units: units)
  }

  var car: PackStore.Entry? { packs.first { $0.id == current } }

  func start() async {
    guard phase == .starting else { return }
    packs = store.entries()
    let last = defaults.string(forKey: "car")
    guard let first = packs.first(where: { $0.id == last }) ?? packs.first else {
      try? SummaryShelf(cars: [], shown: nil).write()
      return phase = .empty
    }
    await open(first.id)
    Task { await makeCards() }
  }

  func show(_ id: String) async {
    guard id != current || overview == nil else { return }
    await open(id)
  }

  func choose(_ period: Period) {
    self.period = period
    redraw()
  }

  // MARK: packs

  /// Adds a pack, or replaces the same car's. The file is read and checked before anything stored changes.
  func importPack(at url: URL) async {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    do {
      let data = try Data(contentsOf: url)
      imported = try await add(data, fileName: url.lastPathComponent)
    } catch {
      problem = error.localizedDescription
    }
    // a file AirDrop or Files handed over is a copy in the app's inbox: the pack is stored, so it can go
    if url.path(percentEncoded: false).contains("/Inbox/") { try? FileManager.default.removeItem(at: url) }
  }

  func loadDemo() async {
    do {
      for demo in DemoCar.allCases { _ = try await add(demo.pack(), fileName: nil, show: false) }
      packs = store.entries()
      if let first = packs.first(where: { $0.isDemo }) { await open(first.id) }
    } catch {
      problem = error.localizedDescription
    }
  }

  func delete(_ id: String) async {
    do { try store.delete(id) } catch { problem = error.localizedDescription }
    packs = store.entries()
    cards.removeAll { $0.car.id == id }
    Task { await makeCards() }
    guard id == current else { return }
    current = nil
    overview = nil
    carScreen = nil
    meshes = nil
    if let next = packs.first { await open(next.id) } else { phase = .empty }
  }

  private func add(_ data: Data, fileName: String?, show: Bool = true) async throws -> Imported {
    importing = true
    defer { importing = false }
    let (entry, lines) = try await onGarage { [self] in try await check(data, fileName: fileName) }
    try store.save(data, as: entry)
    packs = store.entries()
    if show { await open(entry.id) }
    Task { await makeCards() }
    return Imported(car: entry.manifest.model.name, lines: lines)
  }

  /// Reads a pack in the garage's engine: what it is, and what it brings against the same car's last pack.
  private func check(_ data: Data, fileName: String?) async throws -> (PackStore.Entry, [String]) {
    // the garage's engine does the checking, so a bad file never disturbs the car on screen
    let reader = reader
    let old = packs
    let manifest = try JSONDecoder().decode(Manifest.self, from: await garageEngine.load(pack: data))
    var before: Before?
    // what is new is told against the same car's last pack, never against the demo car it takes the place of
    if let same = old.first(where: { $0.id == manifest.model.id && !$0.isDemo }), let pack = try? store.pack(same.id),
      (try? await garageEngine.load(pack: pack)) != nil
    {
      before = try? await garageEngine.screen("before", reader: reader, input: Nothing())
    }
    try await garageEngine.load(pack: data)
    let lines: [String] = try await garageEngine.screen("imported", reader: reader, input: before)
    return (PackStore.Entry(manifest: manifest, fileName: fileName, importedAt: .now, bytes: data.count), lines)
  }

  // MARK: screens

  private func open(_ id: String) async {
    do {
      // the pack says what it holds: the notes kept about it may be from an earlier version of the app
      let manifest = try JSONDecoder().decode(Manifest.self, from: await engine.load(pack: store.pack(id)))
      if let old = packs.first(where: { $0.id == id }), old.manifest != manifest {
        try? store.note(manifest)
        packs = store.entries()
      }
      current = id
      meshes = nil
      reportIndex = nil
      defaults.set(id, forKey: "car")
      var shelf = SummaryShelf.read()
      if shelf.shown != id {
        shelf.shown = id
        try? shelf.write()
        WidgetCenter.shared.reloadAllTimelines()
      }
      try await draw()
      phase = .ready
      await makeMeshes(id)
    } catch {
      current = id
      overview = nil
      carScreen = nil
      phase = .failed(error.localizedDescription)
    }
  }

  private func draw() async throws {
    version += 1
    overview = try await engine.screen("overview", reader: reader, input: period)
    carScreen = try await engine.screen("car", reader: reader, input: CarRequest(period, index: reportIndex))
  }

  /// The car's surfaces. Without them the pages show its outline, so a failure is only said for the owner's own file.
  private func makeMeshes(_ id: String) async {
    let own = wantsOwnModel && hasOwnModel
    do {
      let (shape, surface): (CarShape, CarEngine.Surface) = try await engine.model(own: own)
      let made = try await CarMeshes(shape, surface)
      if id == current, own == (wantsOwnModel && hasOwnModel) { meshes = made }
    } catch {
      guard own, id == current else { return }
      problem = error.localizedDescription
      wantsOwnModel = false
    }
  }

  /// A page of the car on screen, for the period shown; `state` is what the page's blocks set.
  func page<Page: Decodable & Sendable>(_ name: String, _ state: [String: String] = [:]) async throws -> Page {
    let others = name == "compare" ? try await otherCars() : nil
    return try await engine.screen(name, reader: reader, input: PageRequest(period: period, state: state, others: others))
  }

  /// Every other car's monthly figures over all its data, for Compare: from the garage's engine, once per set of packs.
  private func otherCars() async throws -> [OtherCar] {
    let key = packs.map { "\($0.id)@\($0.importedAt.timeIntervalSince1970)" }
    if let made = othersMade, made.key == key { return made.cars.filter { $0.id != current } }
    let cars = try await onGarage { [self] in
      var out: [OtherCar] = []
      for pack in packs {
        let manifest = try JSONDecoder().decode(Manifest.self, from: await garageEngine.load(pack: store.pack(pack.id)))
        let monthly = try JSONDecoder().decode(JSONValue.self, from: try await garageEngine.get("/api/trends/monthly").body)
        out.append(OtherCar(
          id: pack.id, name: pack.manifest.model.name, data_source: manifest.model.data_source,
          hidden_pages: manifest.model.hidden_pages ?? [], monthly: monthly))
      }
      return out
    }
    othersMade = (key, cars)
    return cars.filter { $0.id != current }
  }

  private var othersMade: (key: [String], cars: [OtherCar])?

  /// Opens a page in every window, and in it what the link is about (links from outside a window).
  func go(_ link: PageLink) {
    guard Page(rawValue: link.page) != nil else { return }
    request = (link, (request?.n ?? 0) + 1)
  }

  /// Acknowledges an alert, or every open one (nil). The car is drawn again: its notices count them.
  func acknowledge(_ id: Int?) async {
    do {
      let answer = try await engine.request("POST", id.map { "/api/alerts/\($0)/acknowledge" } ?? "/api/alerts/acknowledge-all")
      if answer.status != 200 { throw CarEngine.Failure(message: String(decoding: answer.body, as: UTF8.self)) }
      acknowledged += 1
      redraw()
      await makeCards()
    } catch {
      problem = error.localizedDescription
    }
  }

  // MARK: notes (M92)

  private(set) var notes: [Note] = []
  private(set) var notesList: NotesList?
  private(set) var notesFile: URL?
  /// next to the acknowledgements' folder (a test gives both a folder of its own)
  private let notesStore: NotesStore

  /// The form's offer for the car on screen.
  func noteForm() async -> NoteForm? {
    try? await engine.screen("note-form", reader: reader, input: Nothing())
  }

  /// What is wrong with an entry, in words; empty: it can be kept.
  func check(_ note: Note) async -> [String] {
    struct Ask: Encodable, Sendable {
      let note: Note
      let today: String
    }
    return (try? await engine.screen("note-check", reader: reader, input: Ask(note: note, today: Note.day()))) ?? []
  }

  /// Keeps an entry (one with the same id replaces it).
  func keep(_ note: Note) async {
    notes.removeAll { $0.id == note.id }
    notes.append(note)
    await notesChanged()
  }

  func forget(_ ids: Set<String>) async {
    notes.removeAll { ids.contains($0.id) }
    await notesChanged()
  }

  /// The entries in words, and the file for the Mac, made again.
  func refreshNotes() async {
    if notes.isEmpty { notes = notesStore.load() }
    struct Ask: Encodable, Sendable {
      let notes: [Note]
      let today: String
    }
    notesList = try? await engine.screen("notes", reader: reader, input: Ask(notes: notes, today: Note.day()))
    notesFile = notes.isEmpty ? nil : try? notesStore.exportFile(notes)
  }

  private func notesChanged() async {
    do { try notesStore.save(notes) } catch { problem = error.localizedDescription }
    await refreshNotes()
  }

  /// An alert acknowledged on the watch: found again by its key (the pack may be newer than the watch's summary), in the
  /// engine of the car on screen, or else in the garage's engine. Both keep acknowledgements in the same folder.
  func acknowledge(_ ack: WatchAck) async {
    struct Open: Decodable {
      let alert_id: Int
      let dedup_key: String?
    }
    func find(in engine: CarEngine) async throws -> Int? {
      let list = try JSONDecoder().decode([Open].self, from: try await engine.get("/api/alerts?status=new").body)
      return list.first { ack.key != nil && $0.dedup_key == ack.key }?.alert_id ?? (ack.key == nil ? ack.id : nil)
    }
    guard packs.contains(where: { $0.id == ack.car }) else { return }
    do {
      if ack.car == current, phase == .ready {
        if let id = try await find(in: engine) { await acknowledge(id) }
        return
      }
      try await onGarage { [self] in
        try await garageEngine.load(pack: store.pack(ack.car))
        if let id = try await find(in: garageEngine) {
          _ = try await garageEngine.request("POST", "/api/alerts/\(id)/acknowledge")
        }
      }
      acknowledged += 1
      await makeCards()
    } catch {
      problem = error.localizedDescription
    }
  }

  /// Shows the car as report `index` of the period had it; nil: the newest.
  func lookBack(to index: Int?) {
    let last = (carScreen?.reports.total ?? 1) - 1
    let next = index.flatMap { $0 >= last ? nil : $0 }
    guard next != reportIndex else { return }
    reportIndex = next
    looking?.cancel()
    looking = Task {
      let screen: CarScreen? = try? await engine.screen("car", reader: reader, input: CarRequest(period, index: next))
      if !Task.isCancelled, let screen { carScreen = screen }
    }
  }

  /// Makes the screen on show again (other days, other units). Only the newest request counts.
  private func redraw() {
    guard phase == .ready else { return }
    work?.cancel()
    looking?.cancel()
    reportIndex = nil
    work = Task {
      do {
        let screen: OverviewScreen = try await engine.screen("overview", reader: reader, input: period)
        let car: CarScreen = try await engine.screen("car", reader: reader, input: CarRequest(period, index: nil))
        if !Task.isCancelled {
          (overview, carScreen) = (screen, car)
          version += 1
        }
      } catch {
        if !Task.isCancelled { problem = error.localizedDescription }
      }
    }
  }

  /// The cards of All cars, the summaries of the widgets and Siri, and the reminders: one pass over every car, again
  /// when a pack, the units, the language, an acknowledgement or the reminders' switch change.
  func makeCards() async {
    let key = CardsKey(packs: packs, reader: reader, version: acknowledged, reminders: remindersOn)
    guard !importing else { return }
    // the same pass already started (after an import, say): wait for it rather than return before it is done
    if key == cardsMade, let running = cardsRun { return await running.value }
    guard key != cardsMade else { return }
    cardsMade = key
    let run = Task { await makeCards(key) }
    cardsRun = run
    await run.value
  }

  private var cardsRun: Task<Void, Never>?

  private func makeCards(_ key: CardsKey) async {
    do {
      let (made, summaries, reminders) = try await onGarage { [self] in
        var cards: [CardScreen] = []
        var summaries: [CarSummary] = []
        var reminders: [Reminder] = []
        garageNote = try await garageEngine.screen("garage-note", reader: key.reader, input: Nothing())
        for pack in key.packs {
          try await garageEngine.load(pack: store.pack(pack.id))
          cards.append(try await garageEngine.screen("card", reader: key.reader, input: Nothing()))
          summaries.append(try await garageEngine.screen("summary", reader: key.reader, input: Nothing()))
          if key.reminders { reminders += try await garageEngine.screen("reminders", reader: key.reader, input: Nothing()) as [Reminder] }
        }
        return (cards, summaries, reminders)
      }
      guard key == cardsMade else { return }
      cards = made
      let shelf = SummaryShelf(cars: summaries, shown: current)
      try? shelf.write()
      WatchLink.shared.send(shelf)
      WidgetCenter.shared.reloadAllTimelines()
      if key.reminders { await Reminders.schedule(reminders) } else { await Reminders.clear() }
    } catch {
      cardsMade = nil
      problem = error.localizedDescription
    }
  }

  /// Reminders of the oil change, the mileage year, a tire losing pressure and data a month old, on this device.
  var remindersOn: Bool {
    didSet {
      defaults.set(remindersOn, forKey: "reminders")
      Task { await makeCards() }
    }
  }

  /// Turns the reminders on, if iOS allows it.
  func remind(_ on: Bool) async {
    remindersOn = on ? await Reminders.allow() : false
    if on, !remindersOn { problem = String(localized: "Notifications are off for Mazda Data: turn them on in the iOS settings.") }
  }

  /// The engine for every car but the one on screen does one thing at a time: an import and the cards would mix cars.
  private func onGarage<T: Sendable>(_ work: @escaping @MainActor () async throws -> T) async throws -> T {
    let before = garageTail
    let job = Task { @MainActor in
      _ = await before?.value
      return try await work()
    }
    garageTail = Task { _ = try? await job.value }
    return try await job.value
  }

  private func remember(_ value: some Encodable, _ key: String) {
    defaults.set(try? JSONEncoder().encode(value), forKey: key)
  }
}

/// For a screen that needs no input.
private struct Nothing: Encodable, Sendable {}

/// The synthetic demo data inside the app; nothing in it comes from a real car.
enum DemoCar: String, CaseIterable {
  case cx5, cx60, mx5

  func pack() throws -> Data {
    guard let url = Bundle.main.url(forResource: "demo-\(rawValue)", withExtension: "cx5pack") else {
      throw CocoaError(.fileNoSuchFile)
    }
    return try Data(contentsOf: url)
  }
}
