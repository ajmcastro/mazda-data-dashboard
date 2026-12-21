import SwiftUI

@main
struct MazdaDashApp: App {
  @State private var model = AppModel()
  @AppStorage("appearance") private var appearance = Appearance.auto
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      RootView()
        .onChange(of: phase) { _, now in
          // Siri asked to open a car
          if now == .active, let id = OpenRequest.car {
            OpenRequest.car = nil
            Task { await model.show(id) }
          }
        }
        .environment(model)
        .tint(.soul)
        // numbers and dates that SwiftUI writes look like the ones the shared engine writes
        .environment(\.locale, Locale(identifier: model.reader.lang == "pt" ? "pt_PT" : "en_GB"))
        .preferredColorScheme(appearance.scheme)
        .onOpenURL { url in
          // a widget opens its car (mazdadata://car/<id>); anything else is a data pack handed over
          if url.scheme == "mazdadata" {
            if url.host() == "car", let id = url.pathComponents.last { Task { await model.show(id) } }
          } else {
            Task { await model.importPack(at: url) }
          }
        }
        .task {
          // `make ios-measure`: print how fast this device is and quit
          if CommandLine.arguments.contains("--measure") { await Measurement.report() }
          // alerts acknowledged on the watch
          WatchLink.shared.acknowledged = { ack in Task { await model.acknowledge(ack) } }
          // fill-ups and service notes written on the watch
          WatchLink.shared.written = { note in Task { await model.keep(note) } }
          WatchLink.shared.start()
          await model.start()
        }
    }
  }
}

enum Appearance: String, CaseIterable {
  case auto, dark, light
  var scheme: ColorScheme? {
    switch self {
    case .auto: nil
    case .dark: .dark
    case .light: .light
    }
  }
}
