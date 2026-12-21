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
    .commands { AppCommands(model: model) }
  }
}

/// The iPad's menus and keyboard (M94), for the window in front.
struct AppCommands: Commands {
  let model: AppModel
  @FocusedValue(\.router) private var router

  private static let pages: [(Page, LocalizedStringKey, KeyEquivalent?)] = [
    (.overview, "Overview", "1"), (.car, "Car", "2"), (.alerts, "Alerts", "3"), (.faults, "Faults", "4"),
    (.warnings, "Warnings", "5"), (.day, "Day", "6"), (.trends, "Trends", "7"), (.compare, "Compare", "8"),
    (.trips, "Trips", "9"), (.diagnostics, "Diagnostics", nil), (.report, "Report", nil), (.health, "Data health", nil),
    (.notes, "Notes", nil), (.cars, "All cars", nil), (.settings, "Settings", nil),
  ]

  var body: some Commands {
    CommandGroup(after: .newItem) {
      Button("Add a data pack…", systemImage: "folder") { router?.choosingPack = true }
        .keyboardShortcut("o")
        .disabled(router == nil)
    }
    CommandMenu("Go") {
      ForEach(Self.pages, id: \.0) { page, name, key in
        if let key {
          Button(name) { router?.page = page }.keyboardShortcut(key).disabled(router == nil)
        } else {
          Button(name) { router?.page = page }.disabled(router == nil)
        }
      }
    }
    CommandMenu("Car") {
      Button("Previous car") { step(-1) }.keyboardShortcut("[").disabled(model.packs.count < 2)
      Button("Next car") { step(1) }.keyboardShortcut("]").disabled(model.packs.count < 2)
      Divider()
      ForEach(model.packs) { pack in
        Button(pack.manifest.model.name) { Task { await model.show(pack.id) } }
      }
    }
  }

  private func step(_ by: Int) {
    let ids = model.packs.map(\.id)
    guard let at = ids.firstIndex(of: model.current ?? "") else { return }
    Task { await model.show(ids[(at + by + ids.count) % ids.count]) }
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
