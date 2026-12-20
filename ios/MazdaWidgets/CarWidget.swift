import AppIntents
import SwiftUI
import WidgetKit

@main
struct MazdaWidgets: WidgetBundle {
  var body: some Widget { CarWidget() }
}

/// A car as its newest data has it. Never live: every size says when the figures are from.
struct CarWidget: Widget {
  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: "car", intent: ChooseCar.self, provider: Shelf()) { entry in
      CarWidgetView(entry: entry).containerBackground(Color.card, for: .widget)
    }
    .configurationDisplayName("Car")
    .description("The newest figures of a car: odometer, fuel, oil change, alerts.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
  }
}

struct CarEntry: TimelineEntry {
  let date: Date
  let summary: CarSummary?
}

/// The figures change only when the app has new data, and then it asks for the widgets again: no timeline to refresh.
struct Shelf: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> CarEntry { CarEntry(date: .now, summary: nil) }

  func snapshot(for choice: ChooseCar, in context: Context) async -> CarEntry {
    CarEntry(date: .now, summary: SummaryShelf.read().car(choice.car?.id))
  }

  func timeline(for choice: ChooseCar, in context: Context) async -> Timeline<CarEntry> {
    Timeline(entries: [await snapshot(for: choice, in: context)], policy: .never)
  }
}

struct CarWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: CarEntry

  var body: some View {
    if let car = entry.summary {
      Group {
        switch family {
        case .accessoryCircular: Circular(car: car)
        case .accessoryRectangular: Rectangular(car: car)
        case .accessoryInline: Text(inline(car))
        case .systemMedium: Medium(car: car)
        case .systemLarge: Large(car: car)
        default: Small(car: car)
        }
      }
      .widgetURL(URL(string: "mazdadata://car/\(car.id)"))
    } else {
      VStack(alignment: .leading, spacing: 4) {
        Image(systemName: "car.side")
        Text("Open Mazda Data once a car is on this device.").font(.caption)
      }
    }
  }

  /// The one line beside the clock: the oil change, or else the fuel.
  private func inline(_ car: CarSummary) -> String {
    if let oil = car.oil { return "\(car.car.short): \(oil.value) \(oil.unit)" }
    if let fuel = car.fuel { return "\(car.car.short): \(fuel.value)" }
    return car.car.short
  }
}

/// When the figures are from: a widget is no live view of the car. Old data is marked; the sentence saying so only where
/// it fits.
private struct AsOf: View {
  let car: CarSummary
  var short = false
  var body: some View {
    Text(short ? car.asOf.text : car.stale ?? car.asOf.text)
      .font(.caption2)
      .foregroundStyle(car.stale == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.caution))
      .lineLimit(2)
  }
}

/// New alerts and listed faults, as small marks; nothing when there are none.
private struct Marks: View {
  let car: CarSummary
  var body: some View {
    HStack(spacing: 8) {
      if car.faults > 0 { Label("\(car.faults)", systemImage: "exclamationmark.octagon.fill").foregroundStyle(Color.soul) }
      if car.alertsNew > 0 { Label("\(car.alertsNew)", systemImage: "bell.badge.fill").foregroundStyle(Color.caution) }
    }
    .font(.caption.weight(.semibold))
    .labelStyle(.titleAndIcon)
    .fixedSize()
  }
}

private struct Small: View {
  let car: CarSummary
  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(car.car.short).font(.headline)
        Spacer()
        Marks(car: car)
      }
      Spacer(minLength: 0)
      if let odometer = car.odometer {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
          Text(odometer.value).font(.figure(.title)).minimumScaleFactor(0.6).lineLimit(1)
          Text(odometer.unit).font(.caption).foregroundStyle(.secondary)
        }
      }
      if let fuel = car.fuel, let pct = fuel.pct {
        Gauge(value: pct, in: 0...100) { Image(systemName: "fuelpump") } currentValueLabel: { Text(fuel.value) }
          .gaugeStyle(.accessoryLinearCapacity)
          .tint(pct < 15 ? Color.caution : Color.steel)
      }
      AsOf(car: car, short: true)
    }
  }
}

private struct Medium: View {
  let car: CarSummary
  var body: some View {
    HStack(spacing: 14) {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(car.car.short).font(.headline).lineLimit(1)
          Marks(car: car)
        }
        CarSilhouette(profile: car.car.profile).frame(maxHeight: 54)
        AsOf(car: car)
      }
      VStack(alignment: .leading, spacing: 8) {
        if let odometer = car.odometer { Figure(label: "Odometer", value: odometer.value, unit: odometer.unit) }
        if let oil = car.oil { Figure(label: "Next oil change", value: oil.value, unit: oil.unit) }
        else if let fuel = car.fuel { Figure(label: "Fuel level", value: fuel.value, unit: "") }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

private struct Large: View {
  let car: CarSummary
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack { Text(car.car.name).font(.headline); Spacer(); Marks(car: car) }
      CarSilhouette(profile: car.car.profile).frame(maxHeight: 70)
      HStack(alignment: .top, spacing: 18) {
        if let odometer = car.odometer {
          Figure(label: "Odometer", value: odometer.value, unit: odometer.unit).frame(maxWidth: .infinity, alignment: .leading)
        }
        if let fuel = car.fuel {
          Figure(label: "Fuel level", value: fuel.value, unit: "", sub: fuel.sub).frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      if let oil = car.oil { Figure(label: "Next oil change", value: oil.value, unit: oil.unit, sub: oil.when) }
      if let tires = car.tires {
        HStack {
          ForEach(tires.wheels, id: \.id) { wheel in
            VStack(spacing: 0) {
              Text(wheel.value).font(.figure(.headline)).foregroundStyle(wheel.low ? Color.caution : .primary)
              Text(wheel.name).font(.caption2).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity)
          }
        }
      }
      ForEach(car.attention.prefix(2), id: \.id) { notice in
        Text(notice.title).font(.caption).foregroundStyle(notice.tone == "bad" ? Color.soul : Color.caution).lineLimit(1)
      }
      Spacer(minLength: 0)
      AsOf(car: car)
    }
  }
}

private struct Figure: View {
  let label: LocalizedStringKey
  let value: String
  let unit: String
  var sub: String?
  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      Text(label).font(.caption2).foregroundStyle(.secondary)
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(value).font(.figure(.title3)).lineLimit(1).fixedSize()
        Text(unit).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
      }
      if let sub { Text(sub).font(.caption2).foregroundStyle(.secondary).lineLimit(2) }
    }
  }
}

private struct Circular: View {
  let car: CarSummary
  var body: some View {
    if let fuel = car.fuel, let pct = fuel.pct {
      Gauge(value: pct, in: 0...100) { Image(systemName: "fuelpump.fill") } currentValueLabel: { Text("\(Int(pct.rounded()))") }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetAccentable()
    } else {
      VStack(spacing: 0) {
        Image(systemName: "car.side")
        Text(car.car.short).font(.caption2).minimumScaleFactor(0.6)
      }
    }
  }
}

private struct Rectangular: View {
  let car: CarSummary
  var body: some View {
    VStack(alignment: .leading, spacing: 1) {
      HStack(spacing: 4) {
        Text(car.car.short).font(.headline).widgetAccentable()
        if car.alertsNew > 0 { Image(systemName: "bell.badge.fill") }
        if car.faults > 0 { Image(systemName: "exclamationmark.octagon.fill") }
      }
      if let oil = car.oil { Text("\(oil.value) \(oil.unit)").font(.caption) }
      if let fuel = car.fuel { Text(fuel.value).font(.caption) }
      Text(car.asOf.text).font(.caption2).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
