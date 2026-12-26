import CarEngine
import Foundation
import PDFKit
import Testing

@testable import MazdaDash

/// The app's own part: the screens the shared engine makes can be read, and the packs are kept safely.
@MainActor @Suite(.serialized)
struct AppModelTests {
  private let folder = FileManager.default.temporaryDirectory.appending(path: "packs-\(UUID().uuidString)")
  private let defaults = UserDefaults(suiteName: "tests-\(UUID().uuidString)")!

  private func model() -> AppModel {
    AppModel(store: PackStore(folder: folder), defaults: defaults, acks: folder.appending(path: "acks"))
  }

  /// A demo pack as a file, as AirDrop hands it over.
  private func file(_ car: DemoCar, name: String = "my car.cx5pack") throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString)-\(name)")
    try car.pack().write(to: url)
    return url
  }

  @Test(arguments: DemoCar.allCases, ["en", "pt"])
  func everyScreenCanBeRead(car: DemoCar, language: String) async throws {
    let engine = CarEngine()
    let reader = Reader(lang: language, units: Units())
    let manifest = try JSONDecoder().decode(Manifest.self, from: await engine.load(pack: car.pack()))
    #expect(manifest.model.id == car.rawValue)
    for preset in ["all", "30d"] {
      let screen: OverviewScreen = try await engine.screen("overview", reader: reader, input: Period(preset: preset))
      #expect(screen.period?.preset == preset)
      #expect(screen.odometer?.value.isEmpty == false)
      #expect(screen.figures.count >= 3)
      #expect(!screen.car.profile.lower.isEmpty && screen.car.profile.wheels.count == 2)
    }
    let card: CardScreen = try await engine.screen("card", reader: reader, input: Period.all)
    #expect(card.odometer?.label == (language == "pt" ? "Conta-quilómetros" : "Odometer"))
  }

  @Test func startsEmptyAndLoadsTheDemo() async {
    let model = model()
    await model.start()
    #expect(model.phase == .empty)
    await model.loadDemo()
    #expect(model.phase == .ready)
    #expect(model.packs.map(\.id) == ["cx5", "cx60", "mx5"])
    await model.makeCards()
    #expect(model.cards.map(\.car.id) == ["cx5", "cx60", "mx5"])
    #expect(model.problem == nil)
  }

  @Test func anImportIsKeptAndShownAgain() async throws {
    let first = model()
    await first.start()
    await first.importPack(at: try file(.mx5))
    #expect(first.current == "mx5")
    #expect(first.imported?.lines.isEmpty == false)
    first.choose(Period(preset: "30d"))

    let second = model()
    await second.start()
    #expect(second.current == "mx5")
    #expect(second.packs.first?.isDemo == false)
    #expect(second.overview?.period?.preset == "30d")
  }

  @Test func theSameCarIsReplacedAndOthersStay() async throws {
    let model = model()
    await model.loadDemo()
    await model.importPack(at: try file(.cx5))
    #expect(model.packs.count == 3)
    #expect(model.packs.first { $0.id == "cx5" }?.isDemo == false)
    // against the demo car everything is news; against its own last pack nothing is
    #expect((model.imported?.lines.count ?? 0) > 1)
    await model.importPack(at: try file(.cx5))
    #expect(model.imported?.lines.count == 1)
  }

  @Test func aBadFileChangesNothing() async throws {
    let model = model()
    await model.importPack(at: try file(.cx5))
    let bad = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).cx5pack")
    try Data("not a pack".utf8).write(to: bad)
    await model.importPack(at: bad)
    #expect(model.problem != nil)
    #expect(model.packs.map(\.id) == ["cx5"])
    #expect(model.phase == .ready && model.current == "cx5")
  }

  @Test func deletingGoesToAnotherCarAndThenToTheStart() async throws {
    let model = model()
    await model.importPack(at: try file(.cx5))
    await model.importPack(at: try file(.mx5))
    await model.delete("mx5")
    #expect(model.current == "cx5" && model.phase == .ready)
    await model.delete("cx5")
    #expect(model.phase == .empty && model.packs.isEmpty)
    let left = try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false))
    #expect(left.filter { $0 != "acks" } == ["packs.json"])
  }

  @Test func whatIsKnownOfAPackIsReadFromItAgain() async throws {
    // an earlier version of the app wrote down less about a pack than this one wants to know
    let store = PackStore(folder: folder)
    let pack = try DemoCar.cx5.pack()
    let poor = Manifest(model: .init(id: "cx5", name: "An old name"), created_at: "", first_data_day: nil, last_data_day: nil)
    try store.save(pack, as: .init(manifest: poor, fileName: "x.cx5pack", importedAt: .now, bytes: pack.count))
    let model = model()
    await model.start()
    #expect(model.packs.first?.manifest.model.name == "Mazda CX-5")
    #expect(store.entries().first?.manifest.model.mesh == false)
  }

  @Test(arguments: DemoCar.allCases)
  func everyDailyPageCanBeRead(car: DemoCar) async throws {
    let model = model()
    await model.importPack(at: try file(car))
    let _: AlertsPage = try await model.page("alerts")
    let faults: [PageSection] = try await model.page("faults")
    let _: [PageSection] = try await model.page("warnings", ["all": "true"])
    let _: [PageSection] = try await model.page("status")
    let day: DayPage = try await model.page("day")
    #expect(!day.rows.isEmpty)
    // a fault of the list, as its row opens it
    for case .rows(let rows) in faults.flatMap(\.blocks) {
      guard let key = rows.first?.link?.arg else { continue }
      let fault: FaultPage = try await model.page("fault", ["key": key])
      #expect(fault.sections.contains { $0.id == "events" })
      break
    }
  }

  @Test(arguments: DemoCar.allCases)
  func everyRemainingPageCanBeRead(car: DemoCar) async throws {
    let model = model()
    await model.loadDemo()
    await model.show(car.rawValue)
    for name in ["trends", "health", "trips", "diagnostics"] {
      let sections: [PageSection] = try await model.page(name)
      #expect(!sections.isEmpty, "\(name)")
    }
    // Compare gets the other cars from the garage's engine
    let compare: [PageSection] = try await model.page("compare")
    if car != .mx5 { #expect(compare.contains { $0.id == "metrics" }) }
    let report: ReportScreen = try await model.page("report")
    #expect(report.sections.first?.id == "options" && report.footer.count == 3)
  }

  /// The PDF is drawn outside the window, so it must bring everything its rows need: without the router the app
  /// stopped on a car whose report has a table.
  @Test(arguments: DemoCar.allCases)
  func theReportBecomesAPDF(car: DemoCar) async throws {
    let model = model()
    await model.start()
    await model.importPack(at: try file(car))
    let report: ReportScreen = try await model.page("report")
    let url = try ReportView.makePDF(report, model: model)
    defer { try? FileManager.default.removeItem(at: url) }
    let pdf = try #require(PDFDocument(url: url))
    #expect(pdf.pageCount >= 1)
    // every section is in it, down to the last
    let text = try #require(pdf.string).filter { !$0.isWhitespace }
    for title in report.sections.filter({ $0.id != "options" }).compactMap(\.title) {
      #expect(text.localizedCaseInsensitiveContains(title.filter { !$0.isWhitespace }), "\(title)")
    }
  }

  @Test func anAcknowledgedAlertStaysSoAfterAnotherPackOfTheCar() async throws {
    let model = model()
    await model.importPack(at: try file(.cx5))
    let before: AlertsPage = try await model.page("alerts")
    let first = try #require(before.items.first)
    await model.acknowledge(first.id)
    #expect(model.problem == nil)
    // the same car again, as a new pack from the Mac
    await model.importPack(at: try file(.cx5))
    let again = AppModel(store: PackStore(folder: folder), defaults: defaults, acks: folder.appending(path: "acks"))
    await again.start()
    let after: AlertsPage = try await again.page("alerts")
    #expect(after.items.count == before.items.count - 1)
    #expect(!after.items.contains { $0.title == first.title && $0.meta == first.meta })
    #expect(again.overview?.alertsNew == before.items.count - 1)
  }

  @Test func packsStayOutOfBackups() async throws {
    let model = model()
    await model.importPack(at: try file(.cx5))
    #expect(try folder.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
  }

  @Test func aModelIdCannotLeaveTheFolder() throws {
    let store = PackStore(folder: folder)
    let manifest = Manifest(model: .init(id: "../evil", name: "x"), created_at: "", first_data_day: nil, last_data_day: nil)
    try store.save(Data([1]), as: .init(manifest: manifest, fileName: "x", importedAt: .now, bytes: 1))
    let files = try FileManager.default.contentsOfDirectory(atPath: folder.path(percentEncoded: false)).sorted()
    #expect(files.filter { $0 != "acks" } == ["___evil.cx5pack", "packs.json"])
  }

  @Test func notesAreKeptCheckedAndReadyForTheMac() async throws {
    let first = model()
    await first.loadDemo()
    let form = try #require(await first.noteForm())
    #expect(form.car.id == first.current && form.currency == "EUR" && form.kinds.count == 6)
    let fill = Note(car: form.car.id, kind: .fillUp, date: Note.day(), paid: 61.4, litres: 33.2, currency: form.currency,
      madeOn: "iPhone", madeAt: Note.now())
    #expect(await first.check(fill).isEmpty)
    var wrong = fill
    wrong.paid = 0
    #expect(await first.check(wrong) == ["Enter the amount paid."])
    await first.keep(fill)
    // one from the watch, for another car
    await first.keep(Note(car: "mx5", kind: .service, date: Note.day(), serviceKind: "tires", note: "Pressure set",
      madeOn: "Apple Watch", madeAt: Note.now()))
    #expect(first.notesList?.rows.count == 2)
    #expect(first.notesList?.rows.contains { $0.car == "mx5" && $0.onMac == nil } == true)

    // kept on the device, and the file the Mac reads (no VIN in it)
    let second = model()
    await second.start()
    await second.refreshNotes()
    #expect(second.notes.count == 2)
    let file = try #require(second.notesFile)
    let json = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    #expect(json["format"] as? Int == 1)
    let entries = try #require(json["entries"] as? [[String: Any]])
    #expect(Set(entries.compactMap { $0["kind"] as? String }) == ["fill_up", "service"])
    #expect(entries.contains { $0["service_kind"] as? String == "tires" && $0["made_on"] as? String == "Apple Watch" })
    #expect(!String(decoding: try Data(contentsOf: file), as: UTF8.self).contains("SAMPLEVIN"))

    await second.forget(Set(second.notes.map(\.id)))
    #expect(second.notesFile == nil && second.notes.isEmpty)
  }
}
