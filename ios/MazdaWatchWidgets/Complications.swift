import AppIntents
import SwiftUI
import WidgetKit

@main
struct MazdaComplications: WidgetBundle {
  var body: some Widget { CarComplication() }
}

/// On the watch face and in the Smart Stack: the fuel at the last report, the oil change, the open alerts. Every one
/// that has room says when its figures are from.
struct CarComplication: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "car", intent: ChooseCar.self, provider: Shelf()) { entry in
      ComplicationView(entry: entry).containerBackground(Color.card, for: .widget)
    }
    .configurationDisplayName("Car")
    .description("Fuel, oil change and alerts of a car, as of its newest data.")
    .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryInline, .accessoryCorner])
  }
}

struct CarEntry: TimelineEntry {
  let date: Date
  let summary: CarSummary?
}

struct Shelf: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> CarEntry { CarEntry(date: .now, summary: nil) }
  func snapshot(for choice: ChooseCar, in context: Context) async -> CarEntry {
    CarEntry(date: .now, summary: SummaryShelf.read().car(choice.car?.id))
  }
  func timeline(for choice: ChooseCar, in context: Context) async -> Timeline<CarEntry> {
    Timeline(entries: [await snapshot(for: choice, in: context)], policy: .never)
  }
  func recommendations() -> [AppIntentRecommendation<ChooseCar>] {
    [AppIntentRecommendation(intent: ChooseCar(), description: "Car")]
  }
}

struct ComplicationView: View {
  @Environment(\.widgetFamily) private var family
  let entry: CarEntry

  var body: some View {
    if let car = entry.summary {
      switch family {
      case .accessoryCircular: Circular(car: car)
      case .accessoryCorner: Corner(car: car)
      case .accessoryInline: Text(inline(car))
      default: Rectangular(car: car)
      }
    } else {
      Image(systemName: "car.side")
    }
  }

  private func inline(_ car: CarSummary) -> String {
    if let oil = car.oil { return "\(car.car.short): \(oil.value) \(oil.unit)" }
    if let fuel = car.fuel { return "\(car.car.short): \(fuel.value)" }
    return car.car.short
  }
}

private struct Circular: View {
  let car: CarSummary
  var body: some View {
    if let pct = car.fuel?.pct {
      Gauge(value: pct, in: 0...100) { Image(systemName: "fuelpump.fill") } currentValueLabel: { Text("\(Int(pct.rounded()))") }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetAccentable()
    } else {
      VStack(spacing: 0) {
        Image(systemName: car.alertsNew > 0 ? "bell.badge.fill" : "car.side")
        Text(car.alertsNew > 0 ? "\(car.alertsNew)" : car.car.short).font(.caption2).minimumScaleFactor(0.6)
      }
    }
  }
}

private struct Corner: View {
  let car: CarSummary
  var body: some View {
    Image(systemName: "fuelpump.fill")
      .widgetLabel {
        if let pct = car.fuel?.pct { Gauge(value: pct, in: 0...100) { Text(car.car.short) } } else { Text(car.car.short) }
      }
  }
}

private struct Rectangular: View {
  let car: CarSummary
  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 4) {
        Text(car.car.short).font(.headline).widgetAccentable()
        if car.alertsNew > 0 { Label("\(car.alertsNew)", systemImage: "bell.badge.fill").font(.caption) }
        if car.faults > 0 { Image(systemName: "exclamationmark.octagon.fill").font(.caption) }
      }
      if let oil = car.oil { Text("\(oil.value) \(oil.unit)").font(.caption) }
      if let fuel = car.fuel { Text(fuel.value).font(.caption) }
      Text(car.asOf.text).font(.caption2).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
