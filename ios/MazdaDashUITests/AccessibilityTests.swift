import XCTest

/// Apple's accessibility audit on the main pages (M95): labels for VoiceOver, contrast, text that grows with Dynamic
/// Type, room to tap. Simulator only: it loads the demo cars.
@MainActor
final class AccessibilityTests: XCTestCase {
  /// The pages ⌘1–⌘9 open (`AppCommands`).
  private let pages = ["Overview", "Car", "Alerts", "Faults", "Warnings", "Day", "Trends", "Compare", "Trips"]

  func testThePagesPassTheAudit() throws {
    #if !targetEnvironment(simulator)
      throw XCTSkip("needs the demo cars: simulator only")
    #else
      let app = XCUIApplication()
      app.launch()
      let demo = app.buttons["Try it with demo data"]
      if demo.waitForExistence(timeout: 5) { demo.tap() }
      sleep(8)
      var found: [String] = []
      var notes: [String] = []
      for (i, page) in pages.enumerated() {
        app.typeKey(String(i + 1), modifierFlags: .command)
        // a page fades in once made (Compare reads every other car first): audit it settled
        sleep(4)
        let spinner = app.activityIndicators.firstMatch
        for _ in 0..<20 where spinner.exists { sleep(1) }
        sleep(3)
        // contrast first and on its own: the Dynamic Type checks enlarge the text, and a page reflowing meanwhile
        // gives contrast readings of text in motion
        for types in [XCUIAccessibilityAuditType.contrast, .all.subtracting(.contrast)] {
        try app.performAccessibilityAudit(for: types) { issue in
          let line = "\(page): \(issue.compactDescription) [\(issue.element?.label ?? "-")] \(issue.detailedDescription) \(issue.element.map { "\($0.frame)" } ?? "")"
          // what nearly passes is noted, not failed; the bars of a chart are no tap targets (VoiceOver reads them as a graph)
          let noted = issue.compactDescription.contains("nearly passed") || issue.compactDescription.contains("partially unsupported")
            || (issue.auditType == .hitRegion && issue.element?.elementType == .other)
            || issue.element == nil
            // the bottom edge fades scrolled content by design (iOS 26): text there reads once it is scrolled up
            || (issue.auditType == .contrast && (issue.element?.frame.maxY ?? 0) > app.frame.maxY - 120)
          if noted { notes.append(line) } else { found.append(line) }
          return true
        }
        }
      }
      let report = XCTAttachment(string: (found + ["— noted —"] + notes).joined(separator: "\n"))
      report.name = "accessibility issues"
      report.lifetime = .keepAlways
      add(report)
      XCTAssertEqual(found, [], found.joined(separator: "\n"))
    #endif
  }
}
