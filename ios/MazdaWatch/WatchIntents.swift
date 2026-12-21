import AppIntents

/// "Log a fill-up": opens the watch app on the fill-up form; the Action button can be set to it.
struct LogFillUpIntent: AppIntent {
  static let title: LocalizedStringResource = "Log a fill-up"
  static let description = IntentDescription("Opens the fill-up form of the car shown last.")
  static let openAppWhenRun = true

  @MainActor func perform() async throws -> some IntentResult {
    WatchRequest.fillUp = true
    return .result()
  }
}

struct WatchShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: LogFillUpIntent(), phrases: ["Log a fill-up in \(.applicationName)"], shortTitle: "Log a fill-up",
      systemImageName: "fuelpump")
  }
}
