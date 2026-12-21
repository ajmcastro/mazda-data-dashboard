import SwiftUI

struct SettingsView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.openURL) private var openURL
  @AppStorage("appearance") private var appearance = Appearance.auto
  @State private var choosing = false
  @State private var deleting: PackStore.Entry?

  private var askingToDelete: Binding<Bool> {
    Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } })
  }

  var body: some View {
    @Bindable var model = model
    NavigationStack {
      Form {
        Section {
          ForEach(model.packs) { pack in
            PackRow(pack: pack)
              .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { deleting = pack } }
              .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { deleting = pack } }
          }
          Button("Add or replace a data pack", systemImage: "folder") { choosing = true }
          Button("Load the demo cars", systemImage: "car.2") { Task { await model.loadDemo() } }
            .disabled(model.packs.contains { !$0.isDemo })
        } header: {
          Text("Cars on this device")
        } footer: {
          Text("AirDrop a new pack from your Mac and it replaces the same car's. Everything stays on this device: the app never sends your data anywhere.")
        }
        Section("Units") {
          Picker("Distance", selection: $model.units.distance) {
            ForEach(Units.Distance.allCases, id: \.self) { Text(verbatim: $0.rawValue) }
          }
          Picker("Fuel consumption", selection: $model.units.consumption) {
            ForEach(Units.Consumption.allCases, id: \.self) { Text(verbatim: $0.name) }
          }
          Picker("Pressure", selection: $model.units.pressure) {
            ForEach(Units.Pressure.allCases, id: \.self) { Text(verbatim: $0.rawValue) }
          }
        }
        Section {
          Toggle("Reminders", isOn: Binding(get: { model.remindersOn }, set: { on in Task { await model.remind(on) } }))
        } header: {
          Text("Reminders")
        } footer: {
          Text("At nine in the morning of the day: the oil change and the end of the mileage year at your recent pace, a tire reaching your limit, and data a month old. Made on this device from the data on it.")
        }
        Section("Appearance") {
          Picker("Appearance", selection: $appearance) {
            Text("Automatic").tag(Appearance.auto)
            Text("Dark").tag(Appearance.dark)
            Text("Light").tag(Appearance.light)
          }
          .pickerStyle(.segmented)
        }
        Section {
          Button("Language", systemImage: "globe") {
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
          }
        } footer: {
          Text("English or Portuguese, chosen for this app in the iOS settings.")
        }
      }
      .scrollContentBackground(.hidden)
      .background(Color.ground)
      .navigationTitle("Settings")
      .toolbarTitleDisplayMode(.inlineLarge)
    }
    .packImporter(isPresented: $choosing)
    .confirmationDialog(
      Text("Delete \(deleting?.manifest.model.name ?? "") from this device?"),
      isPresented: askingToDelete, titleVisibility: .visible
    ) {
      Button("Delete", role: .destructive) {
        if let id = deleting?.id { Task { await model.delete(id) } }
      }
    } message: {
      Text("You can import its data pack again at any time.")
    }
  }
}

private struct PackRow: View {
  let pack: PackStore.Entry
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(pack.manifest.model.name).font(.headline)
      Group {
        if pack.isDemo { Text("Demo data, synthetic") } else { Text(verbatim: pack.fileName ?? "") }
        if let first = day(pack.manifest.first_data_day), let last = day(pack.manifest.last_data_day) {
          Text("Data from \(first) to \(last)")
        } else {
          Text("Trip logs only")
        }
        Text("Imported \(pack.importedAt, format: .dateTime.day().month().year().hour().minute()) · \(Int64(pack.bytes), format: .byteCount(style: .file))")
      }
      .font(.footnote).foregroundStyle(Color.subtle)
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .combine)
  }

  private func day(_ text: String?) -> String? {
    let style = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()
    return text.flatMap { try? style.parse($0) }?.formatted(Date.FormatStyle(timeZone: .gmt).day().month().year())
  }
}

extension Units.Consumption {
  var name: String {
    switch self {
    case .litres: "l/100 km"
    case .kmPerLitre: "km/l"
    case .mpgUK: "mpg (UK)"
    case .mpgUS: "mpg (US)"
    }
  }
}
