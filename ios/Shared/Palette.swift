import SwiftUI

// Shared by the app and its widgets.

/// The look of the web app carried over: graphite and warm paper, Soul Red as the accent, amber for attention.
/// Red and amber always mean something to look at; what is neutral is never drawn in them.
extension Color {
  static let ground = Color(light: 0xEFEBE3, dark: 0x0B0C0E)
  static let card = Color(light: 0xFCFAF6, dark: 0x16181B)
  static let hairline = Color(light: 0xD9D3C6, dark: 0x2A2E34)
  static let soul = Color(light: 0xB3192A, dark: 0xE03545)
  static let caution = Color(light: 0xA56A00, dark: 0xF2AA2E)
  static let calm = Color(light: 0x0B7A65, dark: 0x3DBBA0)
  static let steel = Color(light: 0x3F6E9B, dark: 0x7EA6CC)
  /// Secondary text, dark enough on the cards and the ground to pass WCAG AA (M95); set as the app's secondary style.
  static let subtle = Color(light: 0x57544D, dark: 0xA7AAB0)

  init(light: UInt32, dark: UInt32) {
    #if os(watchOS)
      // the watch is always dark
      self.init(red: Double(dark >> 16 & 0xFF) / 255, green: Double(dark >> 8 & 0xFF) / 255, blue: Double(dark & 0xFF) / 255)
    #else
    self.init(uiColor: UIColor { traits in
      let hex = traits.userInterfaceStyle == .dark ? dark : light
      return UIColor(
        red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255,
        alpha: 1)
    })
    #endif
  }
}

extension Font {
  /// Figures: narrow and heavy, like the digits of an instrument cluster. They follow the reader's text size.
  static func figure(_ style: Font.TextStyle) -> Font {
    .system(style, design: .default, weight: .semibold).width(.condensed).monospacedDigit()
  }
}


/// The side view in metres, the nose at the left, the ground at `height`.
struct CarProfile: Codable, Hashable, Sendable {
  struct Wheel: Codable, Hashable, Sendable { let cx, cy, r: Double }
  let length: Double
  let height: Double
  let lower: String
  let cabin: String
  let wheels: [Wheel]
}
