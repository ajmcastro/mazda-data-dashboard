import ARKit
import SwiftUI

/// The car part by part: in 3D, and as the list that says the same.
struct CarPage: View {
  @Environment(AppModel.self) private var model
  @Environment(Router.self) private var router
  @Environment(\.accessibilityReduceMotion) private var still
  @State private var orbit = Orbit.view(.front)
  @State private var picked: String?
  @State private var flight: Task<Void, Never>?

  var body: some View {
    NavigationStack {
      Group {
        if let screen = model.carScreen {
          // the car stays in place while the list scrolls, so a finger can turn it any way
          GeometryReader { box in
            let beside = box.size.width > box.size.height
            let layout = beside ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            layout {
              stage(screen)
                .frame(maxWidth: .infinity, maxHeight: beside ? .infinity : max(300, box.size.height * 0.42))
              list(screen)
                .frame(maxWidth: beside ? min(440, box.size.width * 0.45) : 760)
                .frame(maxWidth: beside ? nil : .infinity)
            }
          }
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .background(Color.ground)
      .navigationTitle(model.carScreen?.car.short ?? "")
      .toolbarTitleDisplayMode(.inlineLarge)
      .toolbar {
        if model.packs.count > 1 { ToolbarItem(placement: .topBarTrailing) { CarMenu() } }
        if model.hasOwnModel {
          ToolbarItem(placement: .topBarTrailing) {
            Menu("How the car is drawn", systemImage: "cube") {
              @Bindable var model = model
              Picker("How the car is drawn", selection: $model.wantsOwnModel) {
                Text("Your 3D model").tag(true)
                Text("Built-in shape").tag(false)
              }
            }
            .accessibilityIdentifier("drawn-as")
          }
        }
        if ARWorldTrackingConfiguration.isSupported, model.meshes != nil {
          ToolbarItem(placement: .topBarTrailing) {
            Button("See it in the room", systemImage: "arkit") { model.inTheRoom = true }.accessibilityIdentifier("room")
          }
        }
      }
      .fullScreenCover(isPresented: Bindable(model).inTheRoom, onDismiss: { model.roomIsOpen = false }) {
        if let meshes = model.meshes, let screen = model.carScreen { RoomView(car: meshes, states: screen.states) }
      }
    }
    .onChange(of: model.current) { picked = nil }
    .task {
      // `-report 12` opens an earlier report (screenshots)
      if let index = UserDefaults.standard.string(forKey: "report").flatMap(Int.init) { model.lookBack(to: index) }
    }
  }

  private func stage(_ screen: CarScreen) -> some View {
    VStack(spacing: 8) {
      if let meshes = model.meshes, model.shows3D(on: .car, in: router) {
        CarView3D(car: meshes, states: screen.states, pins: screen.pins(picked), orbit: $orbit, picked: $picked)
      } else {
        CarSilhouette(profile: screen.car.profile).padding(24).frame(maxHeight: .infinity)
      }
      HStack(spacing: 8) {
        ForEach(Orbit.View.allCases, id: \.self) { view in
          Button(view.name) { fly(to: .view(view)) }
        }
      }
      // solid, not glass: the label must stand out from what is behind it (M95)
      .buttonStyle(.bordered)
      .tint(.primary)
      .font(.footnote)
      .padding(.bottom, 8)
    }
  }

  private func list(_ screen: CarScreen) -> some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          VStack(alignment: .leading, spacing: 4) {
            Text(screen.headline).font(.headline).fixedSize(horizontal: false, vertical: true)
            if let asOf = screen.asOf { Text(asOf).font(.footnote).foregroundStyle(Color.subtle) }
          }
          .padding(.horizontal, 4)
          if screen.reports.total > 1 { ReportSlider(reports: screen.reports) }
          ForEach(screen.groups) { group in
            VStack(alignment: .leading, spacing: 0) {
              CardTitle(title: group.title).padding(.bottom, 8)
              ForEach(group.parts) { part in
                if part.id != group.parts.first?.id { Divider().overlay(Color.hairline) }
                PartRow(part: part, picked: picked == part.id) { picked = picked == part.id ? nil : part.id }
                  .id(part.id)
              }
            }
            .cardStyle()
          }
          Text(screen.notes.joined(separator: "\n\n")).font(.footnote).foregroundStyle(Color.subtle).padding(.horizontal, 4)
          // the rest of the web's Status page: charts, fill-ups, the car's own warnings, who rides, trips, alarms
          SectionsPage(name: "status", state: .constant([:]))
        }
        .padding(16)
      }
      .onChange(of: picked) { _, id in
        guard let id else { return }
        withAnimation(still ? nil : .default) { scroll.scrollTo(id, anchor: .center) }
      }
    }
  }

  /// Takes the camera to a fixed view, turning the short way round.
  private func fly(to goal: Orbit) {
    flight?.cancel()
    guard !still else { return orbit = goal }
    let from = orbit
    let clock = ContinuousClock()
    let start = clock.now
    flight = Task {
      while !Task.isCancelled {
        let t = Float((clock.now - start) / .seconds(0.6))
        orbit = from.mixed(with: goal, min(1, t))
        if t >= 1 { return }
        try? await Task.sleep(for: .milliseconds(8))
      }
    }
  }
}

extension Orbit.View {
  fileprivate var name: LocalizedStringKey {
    switch self {
    case .front: "Front"
    case .side: "Side"
    case .rear: "Rear"
    case .top: "Top"
    }
  }
}

extension CarScreen {
  var states: [String: PartState] { Dictionary(uniqueKeysWithValues: parts.map { ($0.id, $0.state) }) }

  /// What is pointed at on the car: the parts with something to say, and the one picked.
  func pins(_ picked: String?) -> [(id: String, tone: Tone)] {
    parts.compactMap { part in
      if let badge = part.badge { return (part.id, badge.tone) }
      if part.alerts != nil { return (part.id, .warn) }
      return part.id == picked ? (part.id, .info) : nil
    }
  }
}

private struct PartRow: View {
  @Environment(\.dynamicTypeSize) private var size
  @Environment(Router.self) private var router
  @Environment(AppModel.self) private var model
  let part: CarScreen.Part
  let picked: Bool
  let pick: () -> Void

  var body: some View {
    Button(action: pick) {
      VStack(alignment: .leading, spacing: 6) {
        // one layout, not ViewThatFits (its hidden copy is read too, M95); stacked at the largest text sizes
        (size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline))) {
          name
          if !size.isAccessibilitySize { Spacer(minLength: 12) }
          value
        }
        if let alerts = part.alerts {
          Button { router.go(PageLink(page: "alerts", arg: part.id)) } label: {
            Label(alerts, systemImage: Tone.warn.symbol).font(.footnote).foregroundStyle(Color.caution)
          }
          .buttonStyle(.plain)
        }
        if picked || part.badge != nil {
          ForEach(part.notes, id: \.self) {
            Text($0).font(.footnote).foregroundStyle(Color.subtle).fixedSize(horizontal: false, vertical: true)
          }
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.vertical, 10)
      .padding(.horizontal, 8)
      .background(picked ? Color.steel.opacity(0.18) : .clear, in: .rect(cornerRadius: 10, style: .continuous))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, -8)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(picked ? .isSelected : [])
  }

  private var name: some View { Text(part.name).font(.subheadline) }
  private var value: some View {
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      if let badge = part.badge {
        Text(badge.text).font(.caption.weight(.semibold)).foregroundStyle(badge.tone.color)
          .padding(.horizontal, 8).padding(.vertical, 2).background(badge.tone.color.opacity(0.15), in: .capsule)
      }
      Text(part.value).font(.figure(.headline))
    }
  }
}

/// Goes back through the status reports of the period.
private struct ReportSlider: View {
  @Environment(AppModel.self) private var model
  let reports: CarScreen.Reports

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack {
        Text(reports.text).font(.footnote).foregroundStyle(Color.subtle)
        Spacer()
        if reports.looking != nil { Button("Newest") { model.lookBack(to: nil) }.font(.footnote) }
      }
      Slider(
        value: Binding(get: { Double(model.reportIndex ?? reports.total - 1) }, set: { model.lookBack(to: Int($0.rounded())) }),
        in: 0...Double(reports.total - 1)
      ) { Text("Status report shown") }
      if let looking = reports.looking { Text(looking).font(.footnote).foregroundStyle(Color.subtle) }
    }
    .cardStyle()
  }
}
