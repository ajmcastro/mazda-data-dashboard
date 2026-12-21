import SwiftUI

/// The period, from the toolbar of a page about a period.
struct PeriodButton: View {
  @Environment(AppModel.self) private var model
  @State private var choosing = false
  var body: some View {
    if let period = model.overview?.period {
      Button { choosing = true } label: { Label(period.label, systemImage: "calendar") }
        .labelStyle(.titleAndIcon)
        .accessibilityValue(period.days)
        .sheet(isPresented: $choosing) { PeriodView(shown: period) }
    }
  }
}

/// What every daily page has around it: the car's name, the car switcher, the period.
private struct DailyPage<Content: View>: View {
  @Environment(AppModel.self) private var model
  let title: LocalizedStringKey
  var period = true
  @ViewBuilder let content: Content

  var body: some View {
    ScrollView {
      content
        .padding(.horizontal, 16)
        .padding(.bottom, 24)
        .frame(maxWidth: 900)
        .frame(maxWidth: .infinity)
    }
    .background(Color.ground)
    .navigationTitle(title)
    .navigationSubtitle(model.overview?.car.name ?? "")
    .toolbarTitleDisplayMode(.inlineLarge)
    .toolbar {
      if period { ToolbarItem(placement: .topBarTrailing) { PeriodButton() } }
      if model.packs.count > 1 { ToolbarItem(placement: .topBarTrailing) { CarMenu() } }
    }
  }
}

// MARK: - Alerts

struct AlertsView: View {
  @Environment(AppModel.self) private var model
  @State private var tab = "new"
  @State private var part: String?
  @State private var page: AlertsPage?

  var body: some View {
    NavigationStack {
      DailyPage(title: "Alerts", period: false) {
        if let page {
          VStack(alignment: .leading, spacing: 16) {
            Picker("Alerts", selection: $tab) { ForEach(page.tabs) { Text($0.label).tag($0.id) } }
              .pickerStyle(.segmented)
            if let about = page.part {
              HStack {
                Text(about).font(.subheadline.weight(.semibold))
                Spacer()
                Button("Show all") { part = nil }.font(.subheadline)
              }
              .cardStyle()
            }
            if page.items.isEmpty {
              Label(page.empty, systemImage: Tone.ok.symbol).foregroundStyle(Color.calm).cardStyle()
            }
            ForEach(page.items) { item in AlertCard(item: item) }
            Text(page.notes.joined(separator: "\n\n")).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 4)
          }
        }
      }
      .toolbar {
        if tab == "new", part == nil, (page?.items.count ?? 0) > 1 {
          ToolbarItem(placement: .topBarLeading) {
            Button("Acknowledge all") { Task { await model.acknowledge(nil) } }.tint(.primary)
          }
        }
      }
    }
    .task(id: [String(model.version), tab, part ?? ""]) {
      page = try? await model.page("alerts", ["tab": tab, "part": part ?? ""])
    }
    .onChange(of: model.opening, initial: true) { _, link in
      // a pin of the car opens the alerts about its part
      guard let link, link.page == "alerts" else { return }
      (part, tab) = (link.arg, "new")
      model.opening = nil
    }
  }
}

private struct AlertCard: View {
  @Environment(AppModel.self) private var model
  let item: AlertsPage.Item
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(alignment: .firstTextBaseline, spacing: 8) {
        Image(systemName: item.tone.symbol).foregroundStyle(item.tone.color)
        Text(item.title).font(.subheadline.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
      }
      if let detail = item.detail { Text(detail).font(.subheadline).fixedSize(horizontal: false, vertical: true) }
      Text("\(item.severity) · \(item.meta)").font(.caption).foregroundStyle(.secondary)
      if item.open || item.link != nil {
        HStack {
          if let link = item.link { Button("Open", systemImage: "arrow.forward") { model.go(link) } }
          Spacer()
          if item.open {
            // neutral: on this page red and amber are what the alerts are
            Button("Acknowledge", systemImage: "checkmark") { Task { await model.acknowledge(item.id) } }
          }
        }
        .buttonStyle(.glass)
        .tint(.primary)
        .font(.subheadline)
      }
    }
    .cardStyle()
    .accessibilityElement(children: .contain)
  }
}

// MARK: - Faults

struct FaultsView: View {
  @Environment(AppModel.self) private var model
  @State private var state: [String: String] = [:]
  @State private var path: [String] = []

  var body: some View {
    NavigationStack(path: $path) {
      DailyPage(title: "Faults") { SectionsPage(name: "faults", state: $state) }
        .navigationDestination(for: String.self) { FaultView(key: $0) }
    }
    .onChange(of: model.opening, initial: true) { _, link in
      guard let link, link.page == "faults", let key = link.arg else { return }
      path = [key]
      model.opening = nil
    }
  }
}

/// One fault: a page of its own, pushed on the list.
private struct FaultView: View {
  @Environment(AppModel.self) private var model
  let key: String
  @State private var state: [String: String] = [:]
  @State private var page: FaultPage?

  var body: some View {
    ScrollView {
      if let page { SectionsView(sections: page.sections) { name, value in state[name] = value }.padding(16) } else { ProgressView().padding(60) }
    }
    .background(Color.ground)
    .navigationTitle(page?.title ?? "")
    .navigationBarTitleDisplayMode(.inline)
    .task(id: [String(model.version), state.description]) {
      page = try? await model.page("fault", state.merging(["key": key]) { a, _ in a })
    }
  }
}

// MARK: - Warnings

struct WarningsView: View {
  @Environment(AppModel.self) private var model
  @State private var state: [String: String] = [:]
  var body: some View {
    NavigationStack {
      DailyPage(title: "Warnings") { SectionsPage(name: "warnings", state: $state) }
    }
    .onChange(of: model.opening, initial: true) { _, link in
      guard let link, link.page == "warnings", let code = link.arg else { return }
      state = ["code": code]
      model.opening = nil
    }
    .onChange(of: model.version) { state["offset"] = nil }
  }
}

// MARK: - Day

struct DayView: View {
  @Environment(AppModel.self) private var model
  @State private var day: String?
  @State private var page: DayPage?
  @State private var choosing = false

  var body: some View {
    NavigationStack {
      DailyPage(title: "Day", period: false) {
        if let page {
          VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
              Text(page.title).font(.title2.bold())
              if let summary = page.summary { Text(summary).font(.subheadline).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 4)
            HStack {
              Button { day = page.previous?.day } label: { Label(page.previous?.label ?? "—", systemImage: "chevron.left") }
                .disabled(page.previous == nil)
              Spacer()
              Button("Choose a day", systemImage: "calendar") { choosing = true }.labelStyle(.iconOnly)
              Spacer()
              Button { day = page.next?.day } label: {
                HStack { Text(page.next?.label ?? "—"); Image(systemName: "chevron.right") }
              }
              .disabled(page.next == nil)
            }
            .buttonStyle(.glass)
            if let empty = page.empty {
              Text(empty).foregroundStyle(.secondary).cardStyle()
            } else {
              VStack(spacing: 0) {
                ForEach(page.rows) { row in
                  if row.id != page.rows.first?.id { Divider().overlay(Color.hairline) }
                  RowView(row: row)
                }
              }
              .cardStyle()
            }
            Text(page.notes.joined(separator: "\n\n")).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 4)
          }
          .sheet(isPresented: $choosing) { DayChooser(page: page) { day = $0 } }
        }
      }
    }
    .task(id: [String(model.version), day ?? ""]) {
      page = try? await model.page("day", day.map { ["day": $0] } ?? [:])
    }
    .onChange(of: model.opening, initial: true) { _, link in
      guard let link, link.page == "day", let arg = link.arg else { return }
      day = arg
      model.opening = nil
    }
    .onChange(of: model.current) { day = nil }
  }
}

private struct DayChooser: View {
  @Environment(\.dismiss) private var dismiss
  let page: DayPage
  let choose: (String) -> Void
  @State private var date = Date.now

  private static let style = Date.ISO8601FormatStyle(timeZone: .gmt).year().month().day()

  var body: some View {
    NavigationStack {
      DatePicker("Day", selection: $date, in: range, displayedComponents: .date)
        .datePickerStyle(.graphical)
        .environment(\.timeZone, .gmt)
        .padding()
        .navigationTitle("Choose a day")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button("Show", systemImage: "checkmark") {
              choose(date.formatted(Self.style))
              dismiss()
            }
          }
        }
    }
    .presentationDetents([.medium, .large])
    .onAppear { date = page.day.flatMap { try? Self.style.parse($0) } ?? .now }
  }

  private var range: ClosedRange<Date> {
    let first = page.first.flatMap { try? Self.style.parse($0) } ?? .distantPast
    return first...max(first, page.last.flatMap { try? Self.style.parse($0) } ?? .distantFuture)
  }
}

// MARK: - the remaining pages (M93)

/// A page of the web app told in sections, with the period bar where the web has one.
struct MorePage: View {
  let name: String
  let title: LocalizedStringKey
  var period = true
  @State private var state: [String: String] = [:]

  var body: some View {
    NavigationStack {
      DailyPage(title: title, period: period) { SectionsPage(name: name, state: $state) }
    }
  }
}

/// The report for the workshop, and the same report as a PDF made on this device.
struct ReportView: View {
  @Environment(AppModel.self) private var model
  @State private var state: [String: String] = [:]
  @State private var report: ReportScreen?
  @State private var pdf: URL?
  @State private var failed: String?

  var body: some View {
    NavigationStack {
      DailyPage(title: "Report") {
        if let report {
          VStack(alignment: .leading, spacing: 16) {
            Text(report.title).font(.title3.bold())
            Text(report.made).font(.footnote).foregroundStyle(.secondary)
            SectionsView(sections: report.sections) { name, value in state[name] = value }
            Text(report.footer.joined(separator: "\n\n")).font(.caption).foregroundStyle(.secondary)
          }
        } else if let failed {
          ContentUnavailableView("This page could not be made", systemImage: "exclamationmark.triangle", description: Text(failed))
        } else {
          ProgressView().padding(60).frame(maxWidth: .infinity)
        }
      }
      .toolbar {
        if let pdf { ToolbarItem(placement: .topBarLeading) { ShareLink(item: pdf) { Label("Share as PDF", systemImage: "doc.richtext") } } }
      }
    }
    .task(id: Key(version: model.version, state: state)) {
      do {
        let made: ReportScreen = try await model.page("report", state)
        report = made
        failed = nil
        pdf = try? makePDF(made)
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

  /// The report on A4 pages, in light colours whatever the theme, made on this device (no server).
  private func makePDF(_ report: ReportScreen) throws -> URL {
    let page = CGSize(width: 595, height: 842)
    let margin: CGFloat = 36
    let content = VStack(alignment: .leading, spacing: 14) {
      Text(report.title).font(.title3.bold())
      Text(report.made).font(.footnote).foregroundStyle(.secondary)
      // the choices of what to include stay on the screen
      SectionsView(sections: report.sections.filter { $0.id != "options" })
      Text(report.footer.joined(separator: "\n\n")).font(.caption).foregroundStyle(.secondary)
    }
    .padding(margin)
    .frame(width: page.width, alignment: .leading)
    .environment(model)
    .environment(\.colorScheme, .light)
    let renderer = ImageRenderer(content: content)
    renderer.proposedSize = ProposedViewSize(width: page.width, height: nil)
    let url = FileManager.default.temporaryDirectory.appending(path: "\(report.title.replacingOccurrences(of: ":", with: " -")).pdf")
    var box = CGRect(origin: .zero, size: page)
    guard let context = CGContext(url as CFURL, mediaBox: &box, nil) else { throw CocoaError(.fileWriteUnknown) }
    renderer.render { size, draw in
      // one tall drawing cut into A4 pages
      var top: CGFloat = 0
      while top < size.height {
        context.beginPDFPage(nil)
        context.translateBy(x: 0, y: page.height - (size.height - top))
        draw(context)
        context.endPDFPage()
        top += page.height
      }
    }
    context.closePDF()
    return url
  }
}
