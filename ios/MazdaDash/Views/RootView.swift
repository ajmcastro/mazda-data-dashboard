import SwiftUI

enum Page: String { case overview, car, alerts, faults, warnings, day, trends, compare, trips, diagnostics, report, health, notes, cars, settings }

struct RootView: View {
  @Environment(AppModel.self) private var model
  var body: some View {
    @Bindable var model = model
    Group {
      switch model.phase {
      case .starting:
        ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.ground)
      case .empty:
        WelcomeView()
      case .ready, .failed:
        TabView(selection: $model.page) {
          Tab("Overview", systemImage: "gauge.with.needle", value: Page.overview) { OverviewView() }
          Tab("Car", systemImage: "car.side", value: Page.car) { CarPage() }
          Tab("Alerts", systemImage: "bell", value: Page.alerts) { AlertsView() }
            .badge(model.overview?.alertsNew ?? 0)
          Tab("Faults", systemImage: "exclamationmark.triangle", value: Page.faults) { FaultsView() }
          Tab("Warnings", systemImage: "light.beacon.max", value: Page.warnings) { WarningsView() }
          Tab("Day", systemImage: "calendar.day.timeline.left", value: Page.day) { DayView() }
          TabSection("More pages") {
          Tab("Trends", systemImage: "chart.bar.xaxis", value: Page.trends) { MorePage(name: "trends", title: "Trends") }
          Tab("Compare", systemImage: "arrow.left.arrow.right", value: Page.compare) { MorePage(name: "compare", title: "Compare", period: false) }
          Tab("Trips", systemImage: "road.lanes", value: Page.trips) { MorePage(name: "trips", title: "Trips", period: false) }
          Tab("Diagnostics", systemImage: "stethoscope", value: Page.diagnostics) { MorePage(name: "diagnostics", title: "Diagnostics", period: false) }
          Tab("Report", systemImage: "doc.text", value: Page.report) { ReportView() }
          Tab("Data health", systemImage: "waveform.path.ecg", value: Page.health) { MorePage(name: "health", title: "Data health") }
          }
          Tab("Notes", systemImage: "square.and.pencil", value: Page.notes) { NotesView() }
          Tab("All cars", systemImage: "car.2", value: Page.cars) { GarageView() }
          Tab("Settings", systemImage: "gearshape", value: Page.settings) { SettingsView() }
        }
        .tabViewStyle(.sidebarAdaptable)
      }
    }
    .overlay {
      if model.importing {
        ProgressView("Reading the data pack…").padding(24).glassEffect(in: .rect(cornerRadius: 22, style: .continuous))
      }
    }
    .sheet(item: $model.imported) { ImportedView(imported: $0) }
    .alert("That did not work", isPresented: $model.problem.isPresent) {
      Button("OK") {}
    } message: {
      Text(model.problem ?? "")
    }
  }
}

extension Binding where Value == String? {
  /// Whether there is a text; setting it to false takes the text away.
  fileprivate var isPresent: Binding<Bool> {
    Binding<Bool>(get: { wrappedValue != nil }, set: { if !$0 { wrappedValue = nil } })
  }
}

/// What a new pack brought, shown after AirDrop or Files handed it over.
private struct ImportedView: View {
  @Environment(\.dismiss) private var dismiss
  let imported: AppModel.Imported

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Label { Text(imported.car) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.calm) }
        .font(.title2.bold())
      VStack(alignment: .leading, spacing: 10) {
        ForEach(imported.lines, id: \.self) { Text($0).fixedSize(horizontal: false, vertical: true) }
      }
      Button { dismiss() } label: { Text("Done").frame(maxWidth: .infinity) }
        .buttonStyle(.glassProminent).controlSize(.large)
    }
    .padding(24)
    .presentationDetents([.medium])
    .presentationDragIndicator(.visible)
  }
}
