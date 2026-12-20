import RealityKit
import SwiftUI

/// The car in 3D. A finger turns it, two fingers zoom, a tap picks a part; with `turning` off it is a picture.
struct CarView3D: View {
  let car: CarMeshes
  var states: [String: PartState] = [:]
  /// Parts to point at, with the colour of the pin.
  var pins: [(id: String, tone: Tone)] = []
  @Binding var orbit: Orbit
  @Binding var picked: String?
  var turning = true

  var body: some View {
    // another car is another stage, camera and all: one entity cannot be in the view that comes and the one that goes
    CarStage(car: car, states: states, pins: pins, orbit: $orbit, picked: $picked, turning: turning).id(car.id)
  }
}

private struct CarStage: View {
  @Environment(\.accessibilityReduceMotion) private var still
  let car: CarMeshes
  let states: [String: PartState]
  let pins: [(id: String, tone: Tone)]
  @Binding var orbit: Orbit
  @Binding var picked: String?
  let turning: Bool

  @State private var entity: CarEntity?
  @State private var camera = PerspectiveCamera()
  @State private var last = CGSize.zero
  @State private var zoom: CGFloat = 1

  var body: some View {
    GeometryReader { box in
      let lens = Lens(
        orbit, centre: car.shape.centre, radius: car.shape.radius, width: Float(box.size.width), height: Float(box.size.height))
      RealityView { content in
        content.camera = .virtual
        let entity = CarEntity(car)
        entity.show(states, picked: picked, moving: false)
        content.add(entity.root)
        content.add(Floor.shadow(radius: car.shape.radius))
        let sun = DirectionalLight()
        sun.light.intensity = 1800
        sun.look(at: .zero, from: [3, 8, -5], relativeTo: nil)
        content.add(sun)
        content.add(camera)
        self.entity = entity
      } update: { _ in
        camera.camera.fieldOfViewInDegrees = lens.angle * 180 / .pi
        camera.look(at: lens.centre, from: lens.position, relativeTo: nil)
      }
      .gesture(turn, isEnabled: turning)
      .simultaneousGesture(pinch, isEnabled: turning)
      .simultaneousGesture(
        SpatialTapGesture().onEnded { tap in
          let id = lens.part(at: [Float(tap.location.x), Float(tap.location.y)], of: car.shape, boxes: car.boxes)
          picked = id == picked ? nil : id
        }, isEnabled: turning
      )
      .allowsHitTesting(turning)
      .overlay { if entity != nil { ForEach(pins, id: \.id) { pin in mark(pin.id, pin.tone, lens) } } }
    }
    .onChange(of: states) { entity?.show(states, picked: picked, moving: !still) }
    .onChange(of: picked) { entity?.show(states, picked: picked, moving: !still) }
    .accessibilityHidden(true)  // the list of parts says the same
  }

  @ViewBuilder private func mark(_ id: String, _ tone: Tone, _ lens: Lens) -> some View {
    if let anchor = car.shape.anchors.first(where: { $0.id == id }) {
      let at = lens.place(anchor.at)
      let size: CGFloat = picked == id ? 18 : 12
      Circle().fill(tone.color).stroke(.white, lineWidth: 2).frame(width: size, height: size)
        .shadow(radius: 3)
        .opacity(lens.sees(anchor) ? 1 : 0.35)
        .position(x: CGFloat(at.x), y: CGFloat(at.y))
        .allowsHitTesting(false)
    }
  }

  private var turn: some Gesture {
    DragGesture(minimumDistance: 4)
      .onChanged { drag in
        orbit = orbit.dragged(Float(drag.translation.width - last.width), Float(drag.translation.height - last.height))
        last = drag.translation
      }
      .onEnded { _ in last = .zero }
  }

  private var pinch: some Gesture {
    MagnifyGesture()
      .onChanged { pinch in
        orbit = orbit.zoomed(Float(zoom / pinch.magnification))
        zoom = pinch.magnification
      }
      .onEnded { _ in zoom = 1 }
  }
}
