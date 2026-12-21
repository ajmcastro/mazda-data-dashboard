import SwiftUI
import WatchConnectivity
import WidgetKit

@main
struct MazdaWatchApp: App {
  @State private var model = WatchModel()
  @Environment(\.scenePhase) private var phase
  var body: some Scene {
    WindowGroup {
      CarsView().environment(model).tint(.soul)
        .onChange(of: phase, initial: true) { _, now in
          if now == .active, WatchRequest.fillUp {
            WatchRequest.fillUp = false
            model.askedForFillUp = true
          }
        }
    }
  }
}

/// The watch's side (M91): it keeps the last summaries the iPhone sent, so it works with the iPhone out of reach, and
/// sends back the alerts acknowledged here. It has no database and no engine.
@MainActor @Observable
final class WatchModel: NSObject, WCSessionDelegate {
  private(set) var shelf = SummaryShelf.read()
  /// Acknowledged here and not yet in a summary from the iPhone: left out of what is shown until one arrives.
  private(set) var sent: Set<WatchAck> = []
  var chosen: String?

  override init() {
    super.init()
    sent = Set((try? JSONDecoder().decode([WatchAck].self, from: Data(contentsOf: Self.sentFile))) ?? [])
    chosen = shelf.car(nil)?.id
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  private static let sentFile = URL.applicationSupportDirectory.appending(path: "sent-acks.json")

  var cars: [CarSummary] {
    shelf.cars.map { car in
      var car = car
      let gone = sent.filter { $0.car == car.id }
      car.alerts.removeAll { a in gone.contains { $0.id == a.id || ($0.key != nil && $0.key == a.key) } }
      car.alertsNew = max(0, car.alertsNew - (shelf.car(car.id)!.alerts.count - car.alerts.count))
      return car
    }
  }

  /// A fill-up or service note written here; it waits in the queue until the iPhone takes it (M92).
  func write(_ note: Note) {
    if let data = try? JSONEncoder().encode(note) { WCSession.default.transferUserInfo(["note": data]) }
  }

  /// The fill-up form, asked for by the Action button or Shortcuts.
  var askedForFillUp = false

  func acknowledge(_ alert: CarSummary.Alert, of car: String) {
    let ack = WatchAck(car: car, id: alert.id, key: alert.key)
    sent.insert(ack)
    keepSent()
    if let data = try? JSONEncoder().encode(ack) { WCSession.default.transferUserInfo(["ack": data]) }
  }

  private func keepSent() {
    try? FileManager.default.createDirectory(at: .applicationSupportDirectory, withIntermediateDirectories: true)
    try? JSONEncoder().encode(Array(sent)).write(to: Self.sentFile, options: .atomic)
  }

  private func take(_ context: [String: Any]) {
    guard let data = context["cars"] as? Data, let new = try? JSONDecoder().decode(SummaryShelf.self, from: data) else { return }
    shelf = new
    try? new.write()
    // the iPhone's summary holds what it has received: forget what it no longer lists as new
    sent = sent.filter { ack in new.cars.first { $0.id == ack.car }?.alerts.contains { $0.id == ack.id || ($0.key != nil && $0.key == ack.key) } ?? false }
    keepSent()
    if chosen == nil || !new.cars.contains(where: { $0.id == chosen }) { chosen = new.car(nil)?.id }
    WidgetCenter.shared.reloadAllTimelines()
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    let context = session.receivedApplicationContext
    let data = context["cars"] as? Data
    Task { @MainActor in if let data { take(["cars": data]) } }
  }

  nonisolated func session(_ session: WCSession, didReceiveApplicationContext context: [String: Any]) {
    let data = context["cars"] as? Data
    Task { @MainActor in if let data { take(["cars": data]) } }
  }
}

/// Asked by an intent before the app comes to the front.
@MainActor enum WatchRequest {
  static var fillUp = false
}
