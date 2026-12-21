import Charts
import SwiftUI

/// Draws a page's sections (`mobile/native/blocks.ts`). A block that changes the page calls `set`; a link opens a page.
struct SectionsView: View {
  @Environment(AppModel.self) private var model
  let sections: [PageSection]
  var set: (String, String) -> Void = { _, _ in }

  @State private var width: CGFloat = 0

  var body: some View {
    Group {
      if width >= 820 {
        // a wide screen (M94): the untitled sections at the top across the width, the rest in two columns
        let top = Array(sections.prefix { $0.title == nil })
        let (left, right) = Self.columns(Array(sections.dropFirst(top.count)))
        VStack(alignment: .leading, spacing: 16) {
          ForEach(top) { SectionView(section: $0, set: set) }
          HStack(alignment: .top, spacing: 16) {
            LazyVStack(alignment: .leading, spacing: 16) { ForEach(left) { SectionView(section: $0, set: set) } }
            LazyVStack(alignment: .leading, spacing: 16) { ForEach(right) { SectionView(section: $0, set: set) } }
          }
        }
      } else {
        LazyVStack(alignment: .leading, spacing: 16) {
          ForEach(sections) { SectionView(section: $0, set: set) }
        }
      }
    }
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
  }

  /// Each section to the shorter column so far, by a rough estimate of its height.
  static func columns(_ sections: [PageSection]) -> ([PageSection], [PageSection]) {
    var left: [PageSection] = [], right: [PageSection] = []
    var heights: (CGFloat, CGFloat) = (0, 0)
    for section in sections {
      let h = height(section)
      if heights.0 <= heights.1 { left.append(section); heights.0 += h } else { right.append(section); heights.1 += h }
    }
    return (left, right)
  }

  static func height(_ section: PageSection) -> CGFloat {
    var h: CGFloat = section.title == nil ? 0 : 50
    for block in section.blocks {
      switch block {
      case .text(let text, _, _): h += 22 * (1 + CGFloat(text.count / 60))
      case .rows(let rows): h += rows.reduce(0) { $0 + 44 + 18 * CGFloat($1.lines?.count ?? 0) }
      case .chart: h += 220
      case .figures(let figures): h += 110 * CGFloat((figures.count + 1) / 2)
      case .metric: h += 240
      default: h += 40
      }
    }
    return h + 18 * CGFloat(section.notes?.count ?? 0) * 3
  }
}

/// One section: a card with its title, or the page's text without one. Trends cards side by side when there is room.
private struct SectionView: View {
  @ScaledMetric(relativeTo: .body) private var cardWidth: CGFloat = 300
  let section: PageSection
  var set: (String, String) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      if let title = section.title { CardTitle(title: title, hint: section.hint) }
      if section.blocks.allSatisfy({ if case .metric = $0 { true } else { false } }) {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: min(cardWidth, 900)), spacing: 14, alignment: .top)], spacing: 14) {
          ForEach(Array(section.blocks.enumerated()), id: \.offset) { _, block in BlockView(block: block, set: set) }
        }
      } else {
        ForEach(Array(section.blocks.enumerated()), id: \.offset) { _, block in BlockView(block: block, set: set) }
      }
      if let notes = section.notes, !notes.isEmpty {
        Text(notes.joined(separator: "\n\n")).font(.caption).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true)
      }
    }
    .modifier(SectionCard(card: section.title != nil))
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
  /// a tile's least width grows with the text, so large text gets fewer, wider tiles (M95)
  @ScaledMetric(relativeTo: .body) private var tileWidth: CGFloat = 150
  let block: Block
  var set: (String, String) -> Void

  var body: some View {
    switch block {
    case .text(let text, let muted, let tone):
      Text(text).font(muted ? .footnote : .subheadline)
        .foregroundStyle(tone.map(\.color) ?? (muted ? Color.subtle : .primary))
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
      // one copy of the chips (ViewThatFits keeps a hidden second one, M95), scrolling sideways when they do not fit
      ScrollView(.horizontal, showsIndicators: false) { HStack { ForEach(Array(chips.enumerated()), id: \.offset) { chip($1) } } }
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
      LazyVGrid(columns: [GridItem(.adaptive(minimum: min(tileWidth, 600)), spacing: 12, alignment: .topLeading)], alignment: .leading, spacing: 12) {
        ForEach(figures, id: \.self) { FigureTile(figure: $0) }
      }
    case .metric(let metric): MetricCard(metric: metric)
    case .pager(let text, let name, let previous, let next):
      HStack {
        Text(text).font(.footnote).foregroundStyle(Color.subtle)
        Spacer()
        Button("Previous", systemImage: "chevron.left") { if let previous { set(name, previous) } }.disabled(previous == nil)
        Button("Next", systemImage: "chevron.right") { if let next { set(name, next) } }.disabled(next == nil)
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.glass)
    }
  }

  private func chip(_ chip: Block.Chip) -> some View {
    Text(chip.text).font(.footnote.monospaced()).foregroundStyle(.primary).padding(.horizontal, 10).padding(.vertical, 5)
      .background(Color.hairline.opacity(0.35), in: .capsule)
  }
}

/// A stat tile, as the web's.
private struct FigureTile: View {
  let figure: Block.Figure
  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      Text(figure.label).font(.caption).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true)
      HStack(alignment: .firstTextBaseline, spacing: 4) {
        // a short figure large, a figure in words smaller
        Text(figure.value).font(figure.value.count > 10 ? .headline : .figure(.title2)).foregroundStyle(figure.tone.map(\.color) ?? .primary)
          .fixedSize(horizontal: false, vertical: true)
        if let unit = figure.unit { Text(unit).font(.caption).foregroundStyle(Color.subtle) }
      }
      if let sub = figure.sub { Text(sub).font(.caption2).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true) }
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
        Text(metric.label).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
        Spacer()
        Text(metric.unit).font(.caption.monospaced()).foregroundStyle(Color.subtle).fixedSize()
      }
      if let value = metric.value { Text(value).font(.figure(.title)) }
      if let sub = metric.sub { Text(sub).font(.caption).foregroundStyle(Color.subtle) }
      if let change = metric.change {
        Text(change.text).font(.footnote).foregroundStyle(change.tone == .neutral ? Color.subtle : change.tone.color)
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
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var size
  @Environment(AppModel.self) private var model
  let row: BlockRow
  var set: (String, String) -> Void = { _, _ in }

  var body: some View {
    let content = VStack(alignment: .leading, spacing: 4) {
      // one layout, not ViewThatFits: its hidden second copy of the text is still read by VoiceOver and audits (M95)
      let stacked = size.isAccessibilitySize
      (stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))) {
        title.fixedSize(horizontal: false, vertical: true)
        if !stacked { Spacer(minLength: 8) }
        value
      }
      ForEach(Array((row.lines ?? []).enumerated()), id: \.offset) { _, line in
        Text(line).font(.footnote).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.vertical, 10)
    .padding(.horizontal, 8)
    .background(row.selected == true ? Color.steel.opacity(0.18) : .clear, in: .rect(cornerRadius: 10, style: .continuous))
    .padding(.horizontal, -8)
    .contentShape(.rect)
    if let link = row.link {
      Button { router.go(link) } label: { HStack { content; Image(systemName: "chevron.right").font(.caption).foregroundStyle(Color.subtle) } }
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
        Text(badge.text).font(.caption.weight(.semibold)).foregroundStyle(.primary)
          .padding(.horizontal, 8).padding(.vertical, 2).background(badge.tone.color.opacity(0.08), in: .capsule)
          .overlay(Capsule().strokeBorder(badge.tone.color.opacity(0.35), lineWidth: 0.5))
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
  @Environment(Router.self) private var router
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
      // the legend drawn below in a grey that reads (M95): Swift Charts' own is too pale
      .chartLegend(.hidden)
      .chartYScale(domain: .automatic(includesZero: chart.fromZero ?? false))
      .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) { AxisGridLine().foregroundStyle(Color.hairline); AxisValueLabel() } }
      .chartXSelection(value: chart.daysOpen == true ? $picked : .constant(nil))
      .frame(height: 180)
      .onChange(of: picked) { _, day in
        // tapping a day of a chart of days opens it
        guard chart.daysOpen == true, let day else { return }
        router.go(PageLink(page: "day", arg: day.formatted(.iso8601.year().month().day())))
      }
      if chart.series.count > 1 {
        ScrollView(.horizontal, showsIndicators: false) {
          HStack(spacing: 12) {
            ForEach(chart.series, id: \.name) { series in
              HStack(spacing: 4) {
                Circle().fill(Color.ink(series.ink)).frame(width: 8, height: 8)
                Text(series.name).font(.caption2).foregroundStyle(Color.subtle)
              }
            }
          }
        }
        .accessibilityElement(children: .combine)
      }
      if !chart.unit.isEmpty {
        Text([chart.unit, chart.xUnit.map { "x: \($0)" }].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(Color.subtle)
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
