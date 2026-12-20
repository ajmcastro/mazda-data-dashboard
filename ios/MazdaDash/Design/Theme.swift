import SwiftUI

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

  init(light: UInt32, dark: UInt32) {
    self.init(uiColor: UIColor { traits in
      let hex = traits.userInterfaceStyle == .dark ? dark : light
      return UIColor(
        red: CGFloat(hex >> 16 & 0xFF) / 255, green: CGFloat(hex >> 8 & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255,
        alpha: 1)
    })
  }
}

extension Tone {
  var color: Color {
    switch self {
    case .bad: .soul
    case .warn: .caution
    case .ok: .calm
    case .info: .steel
    case .neutral: .secondary
    }
  }

  var symbol: String {
    switch self {
    case .bad: "exclamationmark.octagon.fill"
    case .warn: "bell.badge.fill"
    case .ok: "checkmark.circle.fill"
    case .info: "questionmark.circle.fill"
    case .neutral: "circle.fill"
    }
  }
}

extension Font {
  /// Figures: narrow and heavy, like the digits of an instrument cluster. They follow the reader's text size.
  static func figure(_ style: Font.TextStyle) -> Font {
    .system(style, design: .default, weight: .semibold).width(.condensed).monospacedDigit()
  }
}

struct CardStyle: ViewModifier {
  func body(content: Content) -> some View {
    content
      .padding(16)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.card, in: .rect(cornerRadius: 22, style: .continuous))
  }
}

extension View {
  func cardStyle() -> some View { modifier(CardStyle()) }
}

/// The title over a card.
struct CardTitle: View {
  let title: String
  var hint: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(title).font(.headline)
      if let hint { Text(hint).font(.caption).foregroundStyle(.secondary) }
    }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isHeader)
  }
}
