import SwiftUI

struct GarageView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.horizontalSizeClass) private var width

  var body: some View {
    NavigationStack {
      ScrollView {
        let columns = [GridItem(.adaptive(minimum: width == .regular ? 400 : 300), spacing: 16, alignment: .top)]
        LazyVGrid(columns: columns, spacing: 16) {
          ForEach(model.cards, id: \.car.id) { card in
            CarCard(card: card, span: model.cards.map(\.car.profile.length).max() ?? 5) {
              Task { await model.show(card.car.id) }
              model.page = .overview
            }
          }
        }
        .padding(.horizontal, 16)
        if model.cards.isEmpty { ProgressView().padding(60) }
        Text(model.garageNote).font(.footnote).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, alignment: .leading).padding(20)
      }
      .background(Color.ground)
      .navigationTitle("All cars")
      .toolbarTitleDisplayMode(.inlineLarge)
    }
    .task(id: model.packs) { await model.makeCards() }
    .task(id: model.units) { await model.makeCards() }
  }
}

private struct CarCard: View {
  let card: CardScreen
  let span: Double
  let open: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(alignment: .firstTextBaseline) {
        Text(card.car.name).font(.title2.bold())
        Spacer()
        if let tag = card.car.tag { Text(tag).font(.caption).foregroundStyle(.secondary) }
      }
      // every car at one scale, so a smaller car looks smaller
      CarSilhouette(profile: card.car.profile, span: span)
      if let odometer = card.odometer {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
          Text(odometer.value).font(.figure(.largeTitle))
          if let unit = odometer.unit { Text(unit).foregroundStyle(.secondary) }
          Spacer()
          if let sub = odometer.sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
        }
        .accessibilityElement(children: .combine)
      }
      if let note = card.note { Text(note).font(.footnote).foregroundStyle(.secondary) }
      if let stale = card.stale { Label(stale, systemImage: "clock").font(.footnote).foregroundStyle(Color.caution) }
      ForEach(card.notices) { notice in
        Label { Text(notice.title).font(.subheadline) } icon: {
          Image(systemName: notice.tone.symbol).foregroundStyle(notice.tone.color)
        }
      }
      Divider().overlay(Color.hairline)
      ForEach(card.figures) { figure in
        HStack(alignment: .firstTextBaseline) {
          Text(figure.label).font(.subheadline).foregroundStyle(.secondary)
          Spacer(minLength: 12)
          VStack(alignment: .trailing, spacing: 2) {
            Text([figure.value, figure.unit].compactMap(\.self).joined(separator: " ")).font(.figure(.headline))
              .foregroundStyle(figure.alert ? Color.caution : .primary)
            if let sub = figure.sub { Text(sub).font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.trailing) }
          }
        }
        .accessibilityElement(children: .combine)
      }
      Button(action: open) { Text("Open").frame(maxWidth: .infinity) }.buttonStyle(.glass).controlSize(.large)
        .accessibilityLabel("Open \(card.car.name)")
    }
    .cardStyle()
  }
}
