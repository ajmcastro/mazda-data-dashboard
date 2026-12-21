import Foundation
import WatchConnectivity
import os

private let log = Logger(subsystem: "mazdadash", category: "watch")

/// The iPhone's side of the watch (M91): it sends the cars' summaries, the newest replacing the last, and takes the
/// alerts acknowledged on the watch. Nothing else crosses, and never a VIN or a pack.
final class WatchLink: NSObject, WCSessionDelegate, @unchecked Sendable {
  static let shared = WatchLink()

  /// What to do with an acknowledgement from the watch; set by the app.
  @MainActor var acknowledged: ((WatchAck) -> Void)?
  /// What to do with an entry written on the watch (M92); set by the app.
  @MainActor var written: ((Note) -> Void)?
  private var pending: Data?

  func start() {
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  /// The summaries the watch keeps; sent again when the watch app is installed later.
  func send(_ shelf: SummaryShelf) {
    guard let data = try? JSONEncoder().encode(shelf) else { return }
    pending = data
    push()
  }

  private func push() {
    let session = WCSession.default
    log.notice("push: state \(session.activationState.rawValue) paired \(session.isPaired) installed \(session.isWatchAppInstalled) data \(self.pending?.count ?? -1)")
    guard WCSession.isSupported(), session.activationState == .activated, session.isPaired, session.isWatchAppInstalled,
      let data = pending
    else { return }
    do { try session.updateApplicationContext(["cars": data]) } catch { log.error("context: \(error.localizedDescription)") }
  }

  func session(_ session: WCSession, activationDidCompleteWith state: WCSessionActivationState, error: Error?) {
    log.notice("activated \(state.rawValue) \(error?.localizedDescription ?? "")")
    push()
  }
  func sessionWatchStateDidChange(_ session: WCSession) { push() }
  func sessionDidBecomeInactive(_ session: WCSession) {}
  func sessionDidDeactivate(_ session: WCSession) { session.activate() }

  func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any] = [:]) {
    if let data = userInfo["note"] as? Data, let note = try? JSONDecoder().decode(Note.self, from: data) {
      Task { @MainActor in written?(note) }
    }
    guard let data = userInfo["ack"] as? Data, let ack = try? JSONDecoder().decode(WatchAck.self, from: data) else { return }
    Task { @MainActor in acknowledged?(ack) }
  }
}
