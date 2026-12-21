import SwiftUI

/// Fill-ups and service notes written here or on the watch, and the file that takes them to the Mac (M92).
struct NotesView: View {
  @Environment(AppModel.self) private var model
  @State private var writing: Note.Kind?
  @State private var forgetting: Set<String>?

  var body: some View {
    NavigationStack {
      List {
        Section {
          Button("Add a fill-up", systemImage: "fuelpump") { writing = .fillUp }
          Button("Add a service note", systemImage: "wrench.and.screwdriver") { writing = .service }
        } footer: {
          if let car = model.packs.first(where: { $0.id == model.current }) {
            Text("For \(car.manifest.model.name), the car on screen.")
          }
        }
        if let list = model.notesList, !list.rows.isEmpty {
          Section {
            ForEach(list.rows) { row in
              NoteRow(row: row, carName: name(of: row.car))
                .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { forgetting = [row.id] } }
            }
          } header: {
            Text("Written on this device or the watch")
          } footer: {
            Text(list.note)
          }
          Section {
            if let file = model.notesFile {
              ShareLink(item: file) { Label("Send to the Mac", systemImage: "square.and.arrow.up") }
            }
            let onMac = Set(list.rows.filter { $0.onMac == true }.map(\.id))
            if !onMac.isEmpty {
              Button("Delete those already on the Mac", systemImage: "checkmark.circle", role: .destructive) { forgetting = onMac }
            }
          }
        } else {
          Section {
            Text("Nothing written yet. Entries stay on this device until you send them to the Mac.")
              .foregroundStyle(Color.subtle)
          }
        }
      }
      .navigationTitle("Notes")
      .task(id: model.current) { await model.refreshNotes() }
      .sheet(item: $writing) { kind in NoteFormView(kind: kind) }
      .confirmationDialog(
        "Delete these entries from this device?", isPresented: Binding(get: { forgetting != nil }, set: { if !$0 { forgetting = nil } }),
        titleVisibility: .visible
      ) {
        Button("Delete", role: .destructive) {
          if let ids = forgetting { Task { await model.forget(ids) } }
        }
      } message: {
        Text("An entry not yet on the Mac is lost.")
      }
    }
  }

  private func name(of car: String) -> String {
    model.packs.first { $0.id == car }?.manifest.model.name ?? car
  }
}

extension Note.Kind: Identifiable {
  var id: String { rawValue }
}

private struct NoteRow: View {
  let row: NotesList.Row
  let carName: String
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(alignment: .firstTextBaseline) {
        Text(row.title).font(.headline)
        Spacer()
        if row.onMac == true {
          Label("On the Mac", systemImage: "checkmark.circle.fill").labelStyle(.iconOnly).foregroundStyle(Color.calm)
            .accessibilityLabel("On the Mac")
        }
      }
      Text([carName, row.detail].joined(separator: " · ")).font(.subheadline).foregroundStyle(Color.subtle)
      Text(row.made).font(.caption).foregroundStyle(Color.subtle)
      ForEach(row.problems, id: \.self) { Text($0).font(.caption).foregroundStyle(Color.caution) }
    }
  }
}

/// One entry for the car on screen; the shared code checks it before it is kept.
private struct NoteFormView: View {
  @Environment(AppModel.self) private var model
  @Environment(\.dismiss) private var dismiss
  let kind: Note.Kind
  @State private var form: NoteForm?
  @State private var day = Date.now
  @State private var paid = ""
  @State private var litres = ""
  @State private var odometer = ""
  @State private var serviceKind = "service"
  @State private var text = ""
  @State private var problems: [String] = []

  var body: some View {
    NavigationStack {
      Form {
        if let form {
          Section {
            DatePicker("Day", selection: $day, in: ...Date.now, displayedComponents: .date)
            if kind == .fillUp {
              NumberField(label: "Amount paid", text: $paid, unit: form.currency)
              NumberField(label: "Litres (optional)", text: $litres, unit: nil)
            } else {
              Picker("Kind", selection: $serviceKind) {
                ForEach(form.kinds, id: \.id) { Text(verbatim: $0.label).tag($0.id) }
              }
              TextField("What was done", text: $text, axis: .vertical)
            }
            NumberField(label: "Odometer (optional)", text: $odometer, unit: form.distanceUnit)
          } header: {
            Text(verbatim: form.car.name)
          } footer: {
            if kind == .fillUp, let note = form.currencyNote { Text(note) }
          }
          if !problems.isEmpty {
            Section { ForEach(problems, id: \.self) { Text($0).foregroundStyle(Color.caution) } }
          }
        } else {
          ProgressView()
        }
      }
      .navigationTitle(kind == .fillUp ? "Fill-up" : "Service note")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) { Button("Keep") { Task { await keep() } }.disabled(form == nil) }
      }
      .task {
        form = await model.noteForm()
        if odometer.isEmpty, let km = form?.odometer { odometer = String(Int(km)) }
      }
    }
  }

  private func keep() async {
    guard let form else { return }
    let note = Note(
      car: form.car.id, kind: kind, date: Note.day(day),
      paid: kind == .fillUp ? (number(paid) ?? 0) : nil, litres: kind == .fillUp ? number(litres) : nil,
      currency: kind == .fillUp ? form.currency : nil,
      serviceKind: kind == .service ? serviceKind : nil, note: kind == .service ? text : nil,
      odometerKm: number(odometer).map { ($0 * form.kmPerUnit).rounded() },
      madeOn: UIDevice.current.model, madeAt: Note.now())
    problems = await model.check(note)
    guard problems.isEmpty else { return }
    await model.keep(note)
    dismiss()
  }
}

/// A number as typed: a comma or a point before the decimals, whatever the device's language; empty is none.
func number(_ text: String) -> Double? {
  let plain = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: " ", with: "")
    .replacingOccurrences(of: "\u{00A0}", with: "").replacingOccurrences(of: ",", with: ".")
  return plain.isEmpty ? nil : Double(plain)
}

private struct NumberField: View {
  let label: LocalizedStringKey
  @Binding var text: String
  let unit: String?
  var body: some View {
    LabeledContent(label) {
      HStack(spacing: 6) {
        TextField("", text: $text).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
        if let unit { Text(verbatim: unit).foregroundStyle(Color.subtle) }
      }
    }
  }
}
