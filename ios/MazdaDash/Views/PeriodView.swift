import SwiftUI

/// Chooses the days the figures are about: a preset counted back from the newest data, or typed days.
struct PeriodView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let shown: PeriodShown
  @State private var from: Date
  @State private var to: Date

  init(shown: PeriodShown) {
    self.shown = shown
    _from = State(initialValue: Self.date(shown.from) ?? .now)
    _to = State(initialValue: Self.date(shown.to) ?? .now)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach(shown.choices) { choice in
            Button {
              model.choose(Period(preset: choice.id))
              dismiss()
            } label: {
              HStack {
                Text(choice.label).foregroundStyle(Color.primary)
                Spacer()
                if choice.id == shown.preset { Image(systemName: "checkmark").fontWeight(.semibold) }
              }
            }
            .accessibilityAddTraits(choice.id == shown.preset ? .isSelected : [])
          }
        } footer: {
          Text("Counted back from the newest data.")
        }
        Section("Other days") {
          DatePicker("From", selection: $from, in: limits.lowerBound...min(to, limits.upperBound), displayedComponents: .date)
          DatePicker("To", selection: $to, in: max(from, limits.lowerBound)...limits.upperBound, displayedComponents: .date)
          Button("Show these days") {
            model.choose(Period(from: Self.text(from), to: Self.text(to)))
            dismiss()
          }
        }
      }
      .environment(\.timeZone, .gmt)
      .navigationTitle("Period")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
  }

  private var limits: ClosedRange<Date> {
    let first = Self.date(shown.first) ?? .distantPast
    return first...max(first, Self.date(shown.last) ?? .distantFuture)
  }

  // days are days, not moments: read and written as UTC
  private static let style = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()
  private static func date(_ day: String?) -> Date? { day.flatMap { try? style.parse($0) } }
  private static func text(_ date: Date) -> String { date.formatted(style) }
}
