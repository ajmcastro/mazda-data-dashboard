import XCTest

/// The car in the room, on a real device: opening and closing AR must leave the 3D car where it was, for every car. The
/// simulator has no AR, so there it is skipped. Run with `make ios-test-device DEVICE=<udid>`; the pictures are in the
/// result (Xcode's report navigator). Turn on Do Not Disturb on the device first.
@MainActor
final class RoomTests: XCTestCase {
  func testTheCarIsStillThereAfterAR() throws {
    let app = XCUIApplication()
    // Only the app's own question for the camera is answered. Anything else that appears on the owner's device (a message, a
    // reminder) is not this test's to touch: the test stops.
    addUIInterruptionMonitor(withDescription: "camera") { [weak self] shown in
      if shown.elementType == .alert, shown.label.contains("Mazda Data") {
        shown.buttons.element(boundBy: shown.buttons.count - 1).tap()
        return true
      }
      self?.continueAfterFailure = false
      XCTFail("something else appeared on the screen: turn on Do Not Disturb and start again")
      return true
    }
    app.launch()
    // by way of the Overview, which has a 3D car of its own: that one stays alive behind the Car page
    sleep(4)
    expectCar("0 overview")
    go(app, to: 1)
    let room = app.buttons["room"]
    try XCTSkipUnless(room.waitForExistence(timeout: 12), "no AR on this device, or no car")
    for round in 1...3 {
      sleep(2)
      expectCar("\(round)a before")
      // the owner's model, the built-in shape and back, for a car that has both
      let drawn = app.buttons["drawn-as"]
      if drawn.exists {
        for choice in [1, 0] {
          drawn.tap()
          sleep(1)
          app.collectionViews.buttons.element(boundBy: choice).tap()
          sleep(2)
          expectCar("\(round)a drawn as \(choice)")
        }
      }
      room.tap()
      use(app, "\(round)b")
      // straight back in, as one does
      app.buttons["leave-room"].tap()
      sleep(3)
      expectCar("\(round)c after")
      room.tap()
      sleep(5)
      keep("\(round)d in again")
      app.buttons["leave-room"].tap()
      sleep(3)
      expectCar("\(round)e after again")
      let change = app.buttons["change-car"]
      guard change.exists else { return }
      change.tap()
      sleep(1)
      app.collectionViews.buttons.element(boundBy: round % 3).tap()
      sleep(4)
      expectCar("\(round)f another car")
      go(app, to: 0)
      sleep(3)
      expectCar("\(round)g its overview")
      go(app, to: 1)
    }
  }

  /// What a person does in there: puts the car somewhere, moves it, turns it, makes it small and big again.
  private func use(_ app: XCUIApplication, _ name: String) {
    sleep(5)
    app.tap()
    let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    middle.tap()
    sleep(2)
    middle.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.55)))
    sleep(1)
    app.rotate(0.6, withVelocity: 1)
    sleep(1)
    keep(name + " in the room")
    let sizes = app.segmentedControls.firstMatch
    if sizes.exists {
      sizes.buttons.element(boundBy: 1).tap()
      sleep(3)
      keep(name + " small")
      sizes.buttons.element(boundBy: 0).tap()
      sleep(3)
    }
    let look = app.buttons["look"]
    if look.exists, look.isEnabled { look.tap() }
    sleep(6)
  }

  /// A page by its place in the tab bar: 0 the Overview, 1 the car.
  private func go(_ app: XCUIApplication, to page: Int) {
    let bar = app.tabBars.buttons
    (bar.count > page ? bar.element(boundBy: page) : app.buttons[["Overview", "Car"][page]].firstMatch).tap()
  }

  /// Keeps the picture, and fails when the place of the car (the upper middle of the screen) is one flat colour.
  private func expectCar(_ name: String) {
    continueAfterFailure = false
    XCTAssertEqual(XCUIApplication().state, .runningForeground, "another app is in front")
    continueAfterFailure = true
    keep(name)
    guard let image = XCUIScreen.main.screenshot().image.cgImage else { return XCTFail("no picture of \(name)") }
    let side = 48
    var grey = [UInt8](repeating: 0, count: side * side)
    let place = CGRect(
      x: Double(image.width) * 0.2, y: Double(image.height) * 0.13, width: Double(image.width) * 0.5, height: Double(image.height) * 0.2)
    let context = CGContext(
      data: &grey, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side, space: CGColorSpaceCreateDeviceGray(),
      bitmapInfo: CGImageAlphaInfo.none.rawValue)
    if let part = image.cropping(to: place) { context?.draw(part, in: CGRect(x: 0, y: 0, width: side, height: side)) }
    // how much of it differs clearly from its corner, the empty ground; a pin alone is far less
    let drawn = grey.count { abs(Int($0) - Int(grey[0])) > 24 }
    XCTAssertGreaterThan(drawn, grey.count / 6, "no car on \(name)")
  }

  private func keep(_ name: String) {
    let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    picture.name = name
    picture.lifetime = .keepAlways
    add(picture)
  }
}
