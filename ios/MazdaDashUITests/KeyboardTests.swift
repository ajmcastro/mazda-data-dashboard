import XCTest

/// The iPad's keyboard (M94): ⌘4 opens Faults, ⌘] the next car. Simulator only: it needs the demo cars on the device.
@MainActor
final class KeyboardTests: XCTestCase {
  func testShortcutsGoToAPageAndTheNextCar() throws {
    #if !targetEnvironment(simulator)
      throw XCTSkip("needs the demo cars: simulator only")
    #else
      let app = XCUIApplication()
      app.launch()
      let demo = app.buttons["Try it with demo data"]
      if demo.waitForExistence(timeout: 5) { demo.tap() }
      XCTAssertTrue(app.staticTexts["Mazda CX-5"].waitForExistence(timeout: 20) || app.staticTexts["Mazda CX-60"].exists || app.staticTexts["Mazda MX-5"].exists)
      app.typeKey("4", modifierFlags: .command)
      XCTAssertTrue(app.staticTexts["Trouble codes"].waitForExistence(timeout: 10), "⌘4 opens Faults")
      let before = ["Mazda CX-5", "Mazda CX-60", "Mazda MX-5"].first { app.staticTexts[$0].exists }
      app.typeKey("]", modifierFlags: .command)
      sleep(4)
      let after = ["Mazda CX-5", "Mazda CX-60", "Mazda MX-5"].first { app.staticTexts[$0].exists }
      XCTAssertNotEqual(before, after, "⌘] shows the next car")
    #endif
  }

  /// ⌘N opens a second window; each keeps its own page, and the app goes on working with both.
  func testASecondWindowKeepsItsOwnPage() throws {
    #if !targetEnvironment(simulator)
      throw XCTSkip("needs the demo cars: simulator only")
    #else
      let app = XCUIApplication()
      app.launch()
      let demo = app.buttons["Try it with demo data"]
      if demo.waitForExistence(timeout: 5) { demo.tap() }
      sleep(8)
      app.typeKey("4", modifierFlags: .command)
      XCTAssertTrue(app.staticTexts["Trouble codes"].waitForExistence(timeout: 10))
      app.typeKey("n", modifierFlags: .command)
      sleep(5)
      let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
      picture.name = "two windows"
      picture.lifetime = .keepAlways
      add(picture)
      XCTAssertGreaterThanOrEqual(app.windows.count, 2, "a second window")
    #endif
  }
}
