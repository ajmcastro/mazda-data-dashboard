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
        .navigationDestination(isPresented: $model.askedForFillUp) {
          if let car = model.cars.first(where: { $0.id == model.chosen }) { FillUpForm(car: car) }
        }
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
        // writing things down (M92): sent to the iPhone, then to the Mac
        HStack {
          NavigationLink { FillUpForm(car: car) } label: { Label("Fill-up", systemImage: "fuelpump") }
          NavigationLink { ServiceForm(car: car) } label: { Label("Service", systemImage: "wrench.and.screwdriver") }
        }
        .labelStyle(.iconOnly)
        .tint(.gray)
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

/// A fill-up at the pump: the amount and the litres with the Digital Crown.
struct FillUpForm: View {
  @Environment(WatchModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let car: CarSummary
  @State private var paid = 50.0
  @State private var litres = 30.0
  @State private var withLitres = true
  @State private var sent = false
  @FocusState private var turning: Field?
  enum Field { case paid, litres }

  var body: some View {
    ScrollView {
      VStack(spacing: 8) {
        Amount(label: "Amount paid", value: paid.formatted(.number.precision(.fractionLength(2))), unit: car.form?.currency ?? "", active: turning == .paid)
          .focusable()
          .focused($turning, equals: .paid)
          .digitalCrownRotation($paid, from: 0, through: 500, by: 0.05, sensitivity: .high, isContinuous: false, isHapticFeedbackEnabled: true)
        if withLitres {
          Amount(label: "Litres", value: litres.formatted(.number.precision(.fractionLength(1))), unit: "l", active: turning == .litres)
            .focusable()
            .focused($turning, equals: .litres)
            .digitalCrownRotation($litres, from: 0, through: 200, by: 0.1, sensitivity: .high, isContinuous: false, isHapticFeedbackEnabled: true)
        }
        Toggle("Litres", isOn: $withLitres).font(.footnote)
        Button(sent ? "Sent to the iPhone" : "Send", systemImage: sent ? "checkmark" : "paperplane") { send() }
          .tint(.steel)
          .disabled(sent || paid <= 0)
      }
    }
    .navigationTitle(car.car.short)
    .onAppear { turning = .paid }
  }

  private func send() {
    model.write(Note(
      car: car.id, kind: .fillUp, date: Note.day(), paid: (paid * 100).rounded() / 100,
      litres: withLitres ? (litres * 10).rounded() / 10 : nil, currency: car.form?.currency,
      madeOn: "Apple Watch", madeAt: Note.now()))
    sent = true
    Task {
      try? await Task.sleep(for: .seconds(1.2))
      dismiss()
    }
  }
}

private struct Amount: View {
  let label: LocalizedStringKey
  let value: String
  let unit: String
  let active: Bool
  var body: some View {
    VStack(spacing: 0) {
      Text(label).font(.caption2).foregroundStyle(.secondary)
      HStack(alignment: .firstTextBaseline, spacing: 3) {
        Text(value).font(.figure(.title2))
        Text(verbatim: unit).font(.caption2).foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 4)
    .background(active ? Color.steel.opacity(0.25) : .clear, in: .rect(cornerRadius: 10))
  }
}

/// A service note: the kind from a list, the note by dictation or Scribble.
struct ServiceForm: View {
  @Environment(WatchModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let car: CarSummary
  @State private var kind = "service"
  @State private var text = ""
  @State private var sent = false

  var body: some View {
    Form {
      Picker("Kind", selection: $kind) {
        ForEach(car.form?.kinds ?? [], id: \.id) { Text(verbatim: $0.label).tag($0.id) }
      }
      TextField("What was done", text: $text)
      Button(sent ? "Sent to the iPhone" : "Send", systemImage: sent ? "checkmark" : "paperplane") {
        model.write(Note(
          car: car.id, kind: .service, date: Note.day(), serviceKind: kind,
          note: text.trimmingCharacters(in: .whitespaces), madeOn: "Apple Watch", madeAt: Note.now()))
        sent = true
        Task {
          try? await Task.sleep(for: .seconds(1.2))
          dismiss()
        }
      }
      .tint(.steel)
      .disabled(sent || text.trimmingCharacters(in: .whitespaces).isEmpty)
    }
    .navigationTitle(car.car.short)
  }
}
