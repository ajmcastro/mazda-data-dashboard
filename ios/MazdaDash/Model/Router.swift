import Observation
import SwiftUI

/// Which page a window shows, and what a link opened in it is about (M94): one per window, so two windows can show
/// two pages of the car on screen. A link opens its page in the window where it was tapped.
@MainActor @Observable
final class Router {
  let id = UUID()
  var page: Page
  /// what a link opened is about (a fault, a day), taken by the page it opens
  var opening: PageLink?
  /// File → Add a data pack, in this window
  var choosingPack = false

  init(page: Page) { self.page = page }

  func go(_ link: PageLink) {
    guard let page = Page(rawValue: link.page) else { return }
    opening = link.arg == nil ? nil : link
    self.page = page
  }
}

/// The window in front, for the menus.
struct FocusedRouterKey: FocusedValueKey {
  typealias Value = Router
}

extension FocusedValues {
  var router: Router? {
    get { self[FocusedRouterKey.self] }
    set { self[FocusedRouterKey.self] = newValue }
  }
}
