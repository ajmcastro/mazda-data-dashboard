import Charts
import SwiftUI

/// Draws a page's sections (`mobile/native/blocks.ts`). A block that changes the page calls `set`; a link opens a page.
struct SectionsView: View {
  @Environment(AppModel.self) private var model
  let sections: [PageSection]
  var set: (String, String) -> Void = { _, _ in }

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 16) {
      ForEach(sections) { section in
        VStack(alignment: .leading, spacing: 12) {
          if let title = section.title { CardTitle(title: title, hint: section.hint) }
          ForEach(Array(section.blocks.enumerated()), id: \.offset) { _, block in BlockView(block: block, set: set) }
          if let notes = section.notes, !notes.isEmpty {
            Text(notes.joined(separator: "\n\n")).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
          }
        }
        .modifier(SectionCard(card: section.title != nil))
      }
    }
  }
}

private struct SectionCard: ViewModifier {
  let card: Bool
  func body(content: Content) -> some View {
    if card { content.cardStyle() } else { content.padding(.horizontal, 4) }
  }
}

struct BlockView: View {
  @Environment(AppModel.self) private var model
  let block: Block
  var set: (String, String) -> Void

  var body: some View {
    switch block {
    case .text(let text, let muted, let tone):
      Text(text).font(muted ? .footnote : .subheadline)
        .foregroundStyle(tone.map(\.color) ?? (muted ? .secondary : .primary))
        .fixedSize(horizontal: false, vertical: true)
    case .rows(let rows):
      VStack(spacing: 0) {
        ForEach(rows) { row in
          if row.id != rows.first?.id { Divider().overlay(Color.hairline) }
          RowView(row: row, set: set)
        }
      }
    case .chart(let chart): BlockChart(chart: chart)
    case .chips(let chips):
      ViewThatFits(in: .horizontal) {
        HStack { ForEach(Array(chips.enumerated()), id: \.offset) { chip($1) } }
        ScrollView(.horizontal) { HStack { ForEach(Array(chips.enumerated()), id: \.offset) { chip($1) } } }
      }
    case .choice(let name, let label, let options, let selected):
      LabeledContent(label) {
        Picker(label, selection: Binding(get: { selected }, set: { set(name, $0) })) {
          ForEach(options) { Text($0.label).tag($0.id) }
        }
        .pickerStyle(.menu)
        .labelsHidden()
        .lineLimit(1)
        .tint(.steel)
      }
      .font(.subheadline)
    case .toggle(let name, let label, let on, let whenOn, let whenOff):
      Toggle(label, isOn: Binding(get: { on }, set: { set(name, $0 ? whenOn : whenOff) })).font(.subheadline).tint(.steel)
    case .figures(let figures):
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12, alignment: .topLeading)], alignment: .leading, spacing: 12) {
        ForEach(figures, id: \.self) { FigureTile(figure: $0) }
      }
    case .metric(let metric): MetricCard(metric: metric)
    case .pager(let text, let name, let previous, let next):
      HStack {
        Text(text).font(.footnote).foregroundStyle(.secondary)
        Spacer()
        Button("Previous", systemImage: "chevron.left") { if let previous { set(name, previous) } }.disabled(previous == nil)
        Button("Next", systemImage: "chevron.right") { if let next { set(name, next) } }.disabled(next == nil)
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.glass)
    }
  }

  private func chip(_ chip: Block.Chip) -> some View {
    Text(chip.text).font(.footnote.monospaced()).padding(.horizontal, 10).padding(.vertical, 5)
      .background(Color.hairline.opacity(0.6), in: .capsule)
  }
}

/// A stat tile, as the web's.
private struct FigureTile: View {
  let figure: Block.Figure
  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(figure.label).font(.caption).foregroundStyle(.secondary)
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        // a short figure large, a figure in words smaller
        Text(figure.value).font(figure.value.count > 10 ? .headline : .figure(.title2)).foregroundStyle(figure.tone.map(\.color) ?? .primary)
        if let unit = figure.unit { Text(unit).font(.caption).foregroundStyle(.secondary) }
      }
      if let sub = figure.sub { Text(sub).font(.caption2).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(12)
    .background(Color.hairline.opacity(0.35), in: .rect(cornerRadius: 12, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// A Trends card: the newest month in red, the others steel, a month not complete paler.
private struct MetricCard: View {
  let metric: Block.Metric
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack(alignment: .firstTextBaseline) {
        Text(metric.label).font(.subheadline.weight(.semibold))
        Spacer()
        Text(metric.unit).font(.caption.monospaced()).foregroundStyle(.secondary)
      }
      if let value = metric.value { Text(value).font(.figure(.title)) }
      if let sub = metric.sub { Text(sub).font(.caption).foregroundStyle(.secondary) }
      if let change = metric.change {
        Text(change.text).font(.footnote).foregroundStyle(change.tone == .neutral ? .secondary : change.tone.color)
          .fixedSize(horizontal: false, vertical: true)
      }
      Charts.Chart {
        ForEach(Array(metric.bars.enumerated()), id: \.offset) { _, bar in
          if let v = bar.v {
            BarMark(x: .value("month", bar.label), y: .value(metric.label, v))
              .foregroundStyle(bar.last ? Color.soul : Color.steel)
              .opacity(bar.partial ? 0.45 : 1)
              .cornerRadius(3)
          }
        }
      }
      .chartYAxis(.hidden)
      .chartXAxis { AxisMarks { AxisValueLabel().font(.caption2) } }
      .frame(height: 80)
      .accessibilityHidden(true)
    }
    .padding(14)
    .background(Color.hairline.opacity(0.35), in: .rect(cornerRadius: 14, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

/// A row: a title and its value, lines under it, perhaps a badge; tapping it opens a page or changes this one.
struct RowView: View {
  @Environment(AppModel.self) private var model
  let row: BlockRow
  var set: (String, String) -> Void = { _, _ in }

  var body: some View {
    let content = VStack(alignment: .leading, spacing: 4) {
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: 8) { title; Spacer(minLength: 8); value }
        VStack(alignment: .leading, spacing: 4) { title; value }
      }
      ForEach(Array((row.lines ?? []).enumerated()), id: \.offset) { _, line in
        Text(line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, 10)
    .padding(.horizontal, 8)
    .background(row.selected == true ? Color.steel.opacity(0.18) : .clear, in: .rect(cornerRadius: 10, style: .continuous))
    .padding(.horizontal, -8)
    .contentShape(.rect)
    if let link = row.link {
      Button { model.go(link) } label: { HStack { content; Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary) } }
        .buttonStyle(.plain).accessibilityElement(children: .combine)
    } else if let change = row.set {
      Button { set(change.name, change.value) } label: { content }.buttonStyle(.plain)
        .accessibilityElement(children: .combine).accessibilityAddTraits(row.selected == true ? .isSelected : [])
    } else {
      content.accessibilityElement(children: .combine)
    }
  }

  private var title: some View {
    HStack(spacing: 8) {
      if let tone = row.tone { Image(systemName: tone.symbol).foregroundStyle(tone.color).font(.caption) }
      Text(row.title).font(row.mono == true ? .subheadline.monospaced() : .subheadline)
    }
  }

  @ViewBuilder private var value: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      if let badge = row.badge {
        Text(badge.text).font(.caption.weight(.semibold)).foregroundStyle(badge.tone.color)
          .padding(.horizontal, 8).padding(.vertical, 2).background(badge.tone.color.opacity(0.15), in: .capsule)
      }
      if let value = row.value { Text(value).font(.figure(.headline)) }
    }
  }
}

extension Color {
  /// The colours of chart series; red and amber are for faults and warnings, as on the web.
  static func ink(_ name: String) -> Color {
    switch name {
    case "soul": .soul
    case "caution": .caution
    case "calm": .calm
    case "steel": .steel
    case "violet": Color(light: 0x7A5BA8, dark: 0xB58BD6)
    case "sand": Color(light: 0x9A7B4F, dark: 0xD6B48B)
    case "mint": Color(light: 0x3E9C88, dark: 0x8BD6C4)
    default: .secondary
    }
  }
}

private struct BlockChart: View {
  @Environment(AppModel.self) private var model
  let chart: Block.ChartBlock
  @State private var picked: Date?
  @State private var pickedLabel: String?

  private var names: [String] { chart.series.map(\.name) }
  private static let utc: Calendar = {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
  }()

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Charts.Chart {
        ForEach(chart.series, id: \.name) { series in
          ForEach(Array(series.points.enumerated()), id: \.offset) { _, point in
            if let v = point.v { mark(series, point, v) }
          }
        }
      }
      .chartForegroundStyleScale(domain: names, range: chart.series.map { Color.ink($0.ink) })
      .chartLegend(chart.series.count > 1 ? .visible : .hidden)
      .chartYScale(domain: .automatic(includesZero: chart.fromZero ?? false))
      .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.hairline); AxisValueLabel() } }
      .chartXSelection(value: chart.daysOpen == true ? $picked : .constant(nil))
      .frame(height: 180)
      .onChange(of: picked) { _, day in
        // tapping a day of a chart of days opens it
        guard chart.daysOpen == true, let day else { return }
        model.go(PageLink(page: "day", arg: day.formatted(.iso8601.year().month().day())))
      }
      if !chart.unit.isEmpty {
        Text([chart.unit, chart.xUnit.map { "x: \($0)" }].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary)
      }
    }
  }

  @ChartContentBuilder private func mark(_ series: ChartSeries, _ point: ChartSeries.Point, _ v: Double) -> some ChartContent {
    let y = PlottableValue.value(series.name, v)
    if chart.x == "category" {
      BarMark(x: .value("x", point.label ?? ""), y: y).foregroundStyle(by: .value("series", series.name)).cornerRadius(3)
    } else if chart.x == "number" {
      // minutes of a drive: a plain number on x
      LineMark(x: .value(chart.xUnit ?? "x", point.t ?? 0), y: y).foregroundStyle(by: .value("series", series.name))
        .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round))
    } else {
      let date = Date(timeIntervalSince1970: (point.t ?? 0) / 1000)
      // whole days are bars a day wide; moments are points in time
      let x = chart.x == "day" ? PlottableValue.value("x", date, unit: .day, calendar: Self.utc) : PlottableValue.value("x", date)
      switch chart.kind {
      case "bar": BarMark(x: x, y: y).foregroundStyle(by: .value("series", series.name))
      case "dots": PointMark(x: x, y: y).foregroundStyle(by: .value("series", series.name)).symbolSize(18)
      default:
        LineMark(x: x, y: y).foregroundStyle(by: .value("series", series.name))
          .interpolationMethod(chart.kind == "step" ? .stepEnd : .linear)
          .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
      }
    }
  }
}

/// A page made of sections: it asks for them again when the car, period, units or language change, or its state does.
struct SectionsPage: View {
  @Environment(AppModel.self) private var model
  let name: String
  @Binding var state: [String: String]
  @State private var sections: [PageSection] = []
  @State private var failed: String?

  var body: some View {
    Group {
      if let failed {
        ContentUnavailableView("This page could not be made", systemImage: "exclamationmark.triangle", description: Text(failed))
      } else if sections.isEmpty {
        ProgressView().padding(60).frame(maxWidth: .infinity)
      } else {
        SectionsView(sections: sections) { name, value in state[name] = value }
      }
    }
    .task(id: Key(version: model.version, state: state)) {
      do {
        sections = try await model.page(name, state)
        failed = nil
      } catch is CancellationError {
      } catch {
        failed = error.localizedDescription
      }
    }
  }

  private struct Key: Equatable {
    let version: Int
    let state: [String: String]
  }
}
