import SwiftUI

@main
struct MazdaDashApp: App {
  @State private var model = AppModel()
  @AppStorage("appearance") private var appearance = Appearance.auto

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(model)
        .tint(.soul)
        // numbers and dates that SwiftUI writes look like the ones the shared engine writes
        .environment(\.locale, Locale(identifier: model.reader.lang == "pt" ? "pt_PT" : "en_GB"))
        .preferredColorScheme(appearance.scheme)
        .onOpenURL { url in Task { await model.importPack(at: url) } }
        .task {
          // `make ios-measure`: print how fast this device is and quit
          if CommandLine.arguments.contains("--measure") { await Measurement.report() }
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
