import SwiftUI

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
