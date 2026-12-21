import Charts
import SwiftUI

struct OverviewView: View {
  @Environment(Router.self) private var router
  @Environment(AppModel.self) private var model
  @Environment(\.horizontalSizeClass) private var width
  @State private var choosingDays = false

  var body: some View {
    NavigationStack {
      ScrollView {
        if let screen = model.overview {
          content(screen)
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: 1100)
            .frame(maxWidth: .infinity)
        } else if case .failed(let message) = model.phase {
          ContentUnavailableView(
            "This car could not be opened", systemImage: "exclamationmark.triangle", description: Text(message))
        }
      }
      .background(Color.ground)
      .navigationTitle(model.overview?.car.short ?? model.car?.manifest.model.name ?? "")
      .toolbarTitleDisplayMode(.inlineLarge)
      .toolbar {
        if model.packs.count > 1 { ToolbarItem(placement: .topBarTrailing) { CarMenu() } }
      }
      .sheet(isPresented: $choosingDays) {
        if let period = model.overview?.period { PeriodView(shown: period) }
      }
    }
  }

  @ViewBuilder private func content(_ screen: OverviewScreen) -> some View {
    VStack(spacing: 16) {
      Hero(screen: screen) { router.page = .car }
      if let period = screen.period {
        Button { choosingDays = true } label: { PeriodLine(period: period) }.buttonStyle(.plain)
      }
      Notices(notices: screen.notices)
      Figures(figures: screen.figures)
      if width == .regular {
        HStack(alignment: .top, spacing: 16) {
          VStack(spacing: 16) { distance(screen); economy(screen) }
          VStack(spacing: 16) { tires(screen); ahead(screen) }
        }
      } else {
        ahead(screen)
        tires(screen)
        distance(screen)
        economy(screen)
      }
      Text([screen.subtitle, screen.source].compactMap(\.self).joined(separator: "\n\n"))
        .font(.footnote).foregroundStyle(Color.subtle).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 4)
    }
  }

  @ViewBuilder private func tires(_ screen: OverviewScreen) -> some View {
    if let tires = screen.tires { TiresCard(tires: tires) }
  }
  @ViewBuilder private func ahead(_ screen: OverviewScreen) -> some View {
    if let ahead = screen.ahead { AheadCard(ahead: ahead) }
  }
  @ViewBuilder private func distance(_ screen: OverviewScreen) -> some View {
    if let chart = screen.charts.distance { ChartCard(chart: chart, kind: .line) }
  }
  @ViewBuilder private func economy(_ screen: OverviewScreen) -> some View {
    if let chart = screen.charts.economy { ChartCard(chart: chart, kind: .months) }
  }
}

/// Changes the car on screen.
struct CarMenu: View {
  @Environment(AppModel.self) private var model
  var body: some View {
    Menu {
      Picker("Car", selection: Binding(get: { model.current }, set: { id in if let id { Task { await model.show(id) } } })) {
        ForEach(model.packs) { Text($0.manifest.model.name).tag(Optional($0.id)) }
      }
    } label: {
      Label("Change car", systemImage: "arrow.left.arrow.right")
    }
    .accessibilityIdentifier("change-car")
  }
}

/// The car and its odometer: the first thing seen.
private struct Hero: View {
  /// the odometer's size, growing with Dynamic Type (M95)
  @ScaledMetric(relativeTo: .largeTitle) private var heroSize: CGFloat = 64
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var width
  @Environment(AppModel.self) private var model
  let screen: OverviewScreen
  let open: () -> Void

  var body: some View {
    let layout = width == .regular ? AnyLayout(HStackLayout(spacing: 40)) : AnyLayout(VStackLayout(spacing: 18))
    layout {
      Button(action: open) {
        Group {
          if let meshes = model.meshes, model.shows3D(on: .overview, in: router) {
            CarView3D(
              car: meshes, states: model.carScreen?.states ?? [:], orbit: .constant(Orbit(azimuth: -0.78, polar: 1.3, distance: 2.35)),
              picked: .constant(nil), turning: false)
          } else {
            CarSilhouette(profile: screen.car.profile)
          }
        }
        .frame(maxWidth: 560)
        .frame(height: width == .regular ? 300 : 230)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel("The car, part by part")
      if let odometer = screen.odometer {
        VStack(spacing: 2) {
          // the iPad's tab bar takes the place of the title
          if width == .regular { Text(screen.car.name).font(.title2.bold()).padding(.bottom, 10) }
          Text(odometer.label).font(.subheadline).foregroundStyle(Color.subtle)
          HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(odometer.value)
              .font(.system(size: heroSize * (width == .regular ? 1.19 : 1), weight: .semibold).width(.condensed).monospacedDigit())
              .contentTransition(.numericText())
              .minimumScaleFactor(0.5).lineLimit(1)
            if let unit = odometer.unit { Text(unit).font(.title3).foregroundStyle(Color.subtle) }
          }
          if let sub = odometer.sub { Text(sub).font(.footnote).foregroundStyle(Color.subtle) }
        }
        .accessibilityElement(children: .combine)
        .frame(maxWidth: .infinity)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 20)
  }
}

private struct PeriodLine: View {
  let period: PeriodShown
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 8) {
        Image(systemName: "calendar").foregroundStyle(Color.subtle)
        Text(period.label).fontWeight(.semibold)
        Spacer(minLength: 8)
        Image(systemName: "chevron.up.chevron.down").font(.caption).foregroundStyle(Color.subtle)
      }
      Text(period.days).font(.footnote).foregroundStyle(Color.subtle)
      if let empty = period.empty { Text(empty).font(.footnote).foregroundStyle(Color.caution) }
    }
    .cardStyle()
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }
}

struct Notices: View {
  let notices: [Notice]
  var body: some View {
    if !notices.isEmpty {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(notices) { notice in
          if notice.id != notices.first?.id { Divider().overlay(Color.hairline).padding(.leading, 36) }
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: notice.tone.symbol).foregroundStyle(notice.tone.color).frame(minWidth: 24)
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
              Text(notice.title).font(.subheadline.weight(.medium))
              if let detail = notice.detail { Text(detail).font(.footnote).foregroundStyle(Color.subtle) }
            }
            .fixedSize(horizontal: false, vertical: true)
          }
          .padding(.vertical, 10)
          .accessibilityElement(children: .combine)
        }
      }
      .padding(.vertical, -6)
      .cardStyle()
    }
  }
}

/// The figures as tiles: two to a row (a last one alone fills its row), all in one row on the iPad, one to a row with
/// very large text.
struct Figures: View {
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.horizontalSizeClass) private var width
  let figures: [Figure]

  var body: some View {
    let across = textSize.isAccessibilitySize ? 1 : width == .regular ? max(1, figures.count) : 2
    VStack(spacing: 16) {
      ForEach(Array(stride(from: 0, to: figures.count, by: across)), id: \.self) { start in
        HStack(alignment: .top, spacing: 16) {
          ForEach(figures[start..<min(start + across, figures.count)]) { FigureTile(figure: $0) }
        }
        .fixedSize(horizontal: false, vertical: true)
      }
    }
  }
}

private struct FigureTile: View {
  let figure: Figure
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(figure.label).font(.subheadline).foregroundStyle(Color.subtle)
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        Text(figure.value).font(.figure(.largeTitle)).foregroundStyle(figure.alert ? Color.caution : .primary)
          .contentTransition(.numericText()).minimumScaleFactor(0.5).lineLimit(1)
        if let unit = figure.unit { Text(unit).font(.footnote).foregroundStyle(Color.subtle) }
      }
      if let fraction = figure.fraction { Gauge(value: fraction) {}.gaugeStyle(LevelGauge(alert: figure.alert)) }
      if let sub = figure.sub {
        Text(sub).font(.caption).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true)
      }
      Spacer(minLength: 0)
    }
    .frame(maxHeight: .infinity, alignment: .top)
    .cardStyle()
    .accessibilityElement(children: .combine)
  }
}

/// A level in ten steps, as a fuel gauge shows it.
private struct LevelGauge: GaugeStyle {
  let alert: Bool
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 3) {
      ForEach(0..<10, id: \.self) { step in
        let part = min(1, max(0, configuration.value * 10 - Double(step)))
        Capsule().fill(Color.hairline).overlay(alignment: .leading) {
          GeometryReader { box in Rectangle().fill(alert ? Color.caution : .steel).frame(width: box.size.width * part) }
        }
        .clipShape(.capsule)
      }
    }
    .frame(height: 8)
    .accessibilityHidden(true)
  }
}

private struct AheadCard: View {
  let ahead: OverviewScreen.Ahead
  @State private var showingBasis = false
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      CardTitle(title: ahead.title)
      ForEach(ahead.lines, id: \.self) { line in
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Capsule().fill(Color.steel).frame(width: 3, height: 14).accessibilityHidden(true)
          Text(line).font(.subheadline).fixedSize(horizontal: false, vertical: true)
        }
      }
      if !ahead.notes.isEmpty {
        DisclosureGroup("What this is based on", isExpanded: $showingBasis) {
          Text(ahead.notes.joined(separator: "\n\n"))
            .font(.footnote).foregroundStyle(Color.subtle).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
        }
        .font(.footnote)
        .tint(.secondary)
      }
    }
    .cardStyle()
  }
}

/// The car from above with its four pressures.
private struct TiresCard: View {
  let tires: OverviewScreen.Tires
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      CardTitle(title: tires.title, hint: tires.unit)
      HStack(spacing: 18) {
        VStack(spacing: 34) { wheel("fl"); wheel("rl") }
        CarFromAbove().frame(width: 92, height: 196).accessibilityHidden(true)
        VStack(spacing: 34) { wheel("fr"); wheel("rr") }
      }
      .frame(maxWidth: .infinity)
      if let note = tires.note {
        Text(note).font(.caption).foregroundStyle(tires.stale ? Color.caution : Color.subtle)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .cardStyle()
  }

  @ViewBuilder private func wheel(_ id: String) -> some View {
    if let wheel = tires.wheels.first(where: { $0.id == id }) {
      VStack(spacing: 2) {
        Text(wheel.value).font(.figure(.title)).foregroundStyle(wheel.low ? Color.caution : .primary)
        Text(wheel.name).font(.caption).foregroundStyle(Color.subtle).multilineTextAlignment(.center)
      }
      .frame(minWidth: 84, minHeight: 70)
      .accessibilityElement(children: .combine)
    }
  }
}

private struct CarFromAbove: View {
  var body: some View {
    Canvas { context, size in
      let w = size.width, h = size.height
      let wheel = CGSize(width: w * 0.15, height: h * 0.16)
      for x in [0, w - wheel.width] {
        for y in [h * 0.15, h * 0.67] {
          context.fill(Path(roundedRect: CGRect(origin: CGPoint(x: x, y: y), size: wheel), cornerRadius: 4), with: .color(.secondary))
        }
      }
      let body = Path(roundedRect: CGRect(x: w * 0.08, y: 0, width: w * 0.84, height: h), cornerRadius: w * 0.3, style: .continuous)
      context.fill(body, with: .color(.card))
      context.stroke(body, with: .color(.secondary.opacity(0.6)), lineWidth: 1.5)
      for (y, height) in [(0.27, 0.13), (0.43, 0.27), (0.73, 0.11)] {
        let glass = CGRect(x: w * 0.2, y: h * y, width: w * 0.6, height: h * height)
        context.fill(Path(roundedRect: glass, cornerRadius: 8, style: .continuous), with: .color(.hairline))
      }
    }
  }
}

private struct ChartCard: View {
  enum Kind { case line, months }
  let chart: Chart
  let kind: Kind
  @State private var picked: Date?

  private var points: [Chart.Point] { chart.points.filter { $0.v != nil } }
  private var shown: Chart.Point? {
    picked.flatMap { date in points.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) } }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(alignment: .top) {
        CardTitle(title: chart.title, hint: chart.hint)
        Spacer()
        if let shown, let value = shown.v {
          VStack(alignment: .trailing, spacing: 2) {
            Text("\(value, format: .number.precision(.fractionLength(kind == .months ? 1 : 0))) \(chart.unit)").font(.figure(.headline))
            Text(shown.date, format: kind == .months ? Self.month : Self.day).font(.caption).foregroundStyle(Color.subtle)
          }
        }
      }
      Charts.Chart(points) { point in
        if kind == .months {
          BarMark(x: .value("Month", point.date, unit: .month, calendar: Self.calendar), y: .value(chart.unit, point.v ?? 0), width: .ratio(0.6))
            .foregroundStyle(Color.calm.opacity(shown == nil || shown?.id == point.id ? 1 : 0.4))
            .cornerRadius(5)
        } else {
          AreaMark(x: .value("Day", point.date), yStart: .value(chart.unit, floor), yEnd: .value(chart.unit, point.v ?? floor))
            .foregroundStyle(.linearGradient(colors: [.steel.opacity(0.4), .steel.opacity(0)], startPoint: .top, endPoint: .bottom))
          LineMark(x: .value("Day", point.date), y: .value(chart.unit, point.v ?? floor))
            .foregroundStyle(Color.steel).lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
          if shown?.id == point.id {
            PointMark(x: .value("Day", point.date), y: .value(chart.unit, point.v ?? floor)).foregroundStyle(Color.steel)
          }
        }
      }
      .chartXSelection(value: $picked)
      .chartYScale(domain: .automatic(includesZero: kind == .months))
      .chartXAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisValueLabel(format: kind == .months ? Self.shortMonth : Self.shortDay) } }
      .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.hairline); AxisValueLabel() } }
      .frame(height: 180)
      .sensoryFeedback(.selection, trigger: shown?.id) { _, new in new != nil }
    }
    .cardStyle()
  }

  /// The line chart's lowest value: an odometer does not start at zero.
  private var floor: Double { points.compactMap(\.v).min() ?? 0 }

  // days and months are UTC days in the data
  private static let calendar: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
  }()
  private static let day = Date.FormatStyle(timeZone: .gmt).day().month().year()
  private static let month = Date.FormatStyle(timeZone: .gmt).month(.wide).year()
  private static let shortDay = Date.FormatStyle(timeZone: .gmt).day().month(.abbreviated)
  private static let shortMonth = Date.FormatStyle(timeZone: .gmt).month(.abbreviated)
}
