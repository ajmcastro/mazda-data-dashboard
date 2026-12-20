import AppIntents

/// "How is my car?" in Siri and Shortcuts: what the newest data says, in one sentence.
struct CarStatusIntent: AppIntent {
  static let title: LocalizedStringResource = "How is my car"
  static let description = IntentDescription("The newest figures of a car, as of its newest data.")
  @Parameter(title: "Car") var car: CarChoice?

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let summary = SummaryShelf.read().car(car?.id) else { return .result(dialog: "There is no car in Mazda Data yet.") }
    return .result(dialog: "\(summary.said.status)")
  }
}

/// "When is the next oil change?": the car's own countdown, and the dates at the recent pace.
struct OilChangeIntent: AppIntent {
  static let title: LocalizedStringResource = "Next oil change"
  static let description = IntentDescription("What is left on the car's oil countdown, and when that falls at the recent pace.")
  @Parameter(title: "Car") var car: CarChoice?

  func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let summary = SummaryShelf.read().car(car?.id) else { return .result(dialog: "There is no car in Mazda Data yet.") }
    return .result(dialog: "\(summary.said.oil)")
  }
}

/// Opens the app on a car.
struct OpenCarIntent: AppIntent {
  static let title: LocalizedStringResource = "Open a car"
  static let openAppWhenRun = true
  @Parameter(title: "Car") var car: CarChoice

  @MainActor func perform() async throws -> some IntentResult {
    OpenRequest.car = car.id
    return .result()
  }
}

/// A car an intent asked the app to show; the app takes it when it comes to the front.
@MainActor enum OpenRequest {
  static var car: String?
}

struct CarShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: CarStatusIntent(), phrases: ["How is my car in \(.applicationName)", "Car status in \(.applicationName)"],
      shortTitle: "How is my car", systemImageName: "car")
    AppShortcut(
      intent: OilChangeIntent(), phrases: ["When is the next oil change in \(.applicationName)", "Oil change in \(.applicationName)"],
      shortTitle: "Next oil change", systemImageName: "drop")
    AppShortcut(intent: OpenCarIntent(), phrases: ["Open \(\.$car) in \(.applicationName)"], shortTitle: "Open a car", systemImageName: "car.side")
  }
}
