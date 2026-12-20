import SwiftUI

/// One card per car; the Digital Crown turns from car to car.
struct CarsView: View {
  @Environment(WatchModel.self) private var model

  var body: some View {
    @Bindable var model = model
    NavigationStack {
      if model.cars.isEmpty {
        ContentUnavailableView {
          Label("No car yet", systemImage: "car.side")
        } description: {
          Text("Open Mazda Data on the iPhone: its cars come here.")
        }
      } else {
        TabView(selection: $model.chosen) {
          ForEach(model.cars) { car in
            CarCard(car: car).tag(Optional(car.id))
          }
        }
        .tabViewStyle(.verticalPage)
      }
    }
  }
}

struct CarCard: View {
  let car: CarSummary

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 10) {
        CarSilhouette(profile: car.car.profile).frame(height: 34)
        Text(car.stale ?? car.asOf.text)
          .font(.footnote)
          .foregroundStyle(car.stale == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(Color.caution))
        if let odometer = car.odometer { Figure(label: "Odometer", value: odometer.value, unit: odometer.unit) }
        if let fuel = car.fuel {
          VStack(alignment: .leading, spacing: 2) {
            Text("Fuel level").font(.caption2).foregroundStyle(.secondary)
            if let pct = fuel.pct {
              Gauge(value: pct, in: 0...100) { EmptyView() } currentValueLabel: { Text(fuel.value) }
                .gaugeStyle(.accessoryLinearCapacity)
                .tint(pct < 15 ? Color.caution : Color.steel)
            }
            Text(fuel.value).font(.figure(.title3))
            if let sub = fuel.sub { Text(sub).font(.caption2).foregroundStyle(.secondary) }
          }
        }
        if let oil = car.oil { Figure(label: "Next oil change", value: oil.value, unit: oil.unit, sub: oil.when) }
        if let tires = car.tires {
          Grid(horizontalSpacing: 6, verticalSpacing: 4) {
            ForEach(Array(stride(from: 0, to: tires.wheels.count, by: 2)), id: \.self) { i in
              GridRow {
                ForEach(tires.wheels[i..<min(i + 2, tires.wheels.count)], id: \.id) { wheel in
                  VStack(spacing: 0) {
                    Text(wheel.value).font(.figure(.headline)).foregroundStyle(wheel.low ? Color.caution : .primary)
                    Text(wheel.name).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
                  }
                  .frame(maxWidth: .infinity)
                }
              }
            }
          }
        }
        NavigationLink {
          AlertsView(car: car.id)
        } label: {
          Label(car.alertsNew == 0 ? String(localized: "No new alerts") : String(localized: "New alerts: \(car.alertsNew)"), systemImage: "bell")
            .foregroundStyle(car.alertsNew == 0 ? Color.primary : Color.caution)
        }
        .tint(car.alertsNew == 0 ? Color.gray : Color.caution)
        .disabled(car.alerts.isEmpty)
        if car.faults > 0 {
          Label("Faults listed: \(car.faults)", systemImage: "exclamationmark.octagon").foregroundStyle(Color.soul)
        }
        if let drive = car.drive {
          VStack(alignment: .leading, spacing: 2) {
            Text("Newest drive").font(.caption2).foregroundStyle(.secondary)
            Text(drive.title).font(.headline)
            Text([drive.when, drive.detail].compactMap { $0 }.joined(separator: " · ")).font(.caption2).foregroundStyle(.secondary)
          }
        }
      }
    }
    .navigationTitle(car.car.short)
    .containerBackground(Color.soul.opacity(0.18).gradient, for: .tabView)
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
        Text(value).font(.figure(.title2))
        Text(unit).font(.caption2).foregroundStyle(.secondary)
      }
      if let sub { Text(sub).font(.caption2).foregroundStyle(.secondary) }
    }
  }
}

/// The car's new alerts; acknowledging one reaches the iPhone the next time they are in touch.
struct AlertsView: View {
  @Environment(WatchModel.self) private var model
  let car: String

  var body: some View {
    let alerts = model.cars.first { $0.id == car }?.alerts ?? []
    List {
      ForEach(alerts) { alert in
        VStack(alignment: .leading, spacing: 3) {
          Text(alert.title).font(.headline).foregroundStyle(alert.tone == "bad" ? Color.soul : alert.tone == "warn" ? Color.caution : .primary)
          if let detail = alert.detail { Text(detail).font(.caption2).lineLimit(4) }
          Text(alert.at).font(.caption2).foregroundStyle(.secondary)
        }
        .swipeActions {
          Button("Acknowledge", systemImage: "checkmark") { model.acknowledge(alert, of: car) }.tint(.steel)
        }
      }
    }
    .overlay {
      if alerts.isEmpty { Text("All clear: no unacknowledged alerts.").font(.footnote).multilineTextAlignment(.center) }
    }
    .navigationTitle("Alerts")
  }
}
