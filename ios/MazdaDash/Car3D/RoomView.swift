import ARKit
import RealityKit
import SwiftUI

/// The car on the floor or on a table, through the camera. The camera's picture stays in iOS: the app neither sees nor
/// keeps it.
///
/// It is an `ARView` and not a `RealityView` with a tracked camera: the tracking of the latter is the whole app's, and the
/// other 3D views kept following it after it was closed. No other 3D view may exist meanwhile (`AppModel.shows3D`).
struct RoomView: View {
  @Environment(\.dismiss) private var dismiss
  let car: CarMeshes
  let states: [String: PartState]

  @State private var realSize = true
  @State private var placed = false
  @State private var problem: LocalizedStringKey?
  @State private var here = 0

  var body: some View {
    Room(car: car, states: states, realSize: realSize, here: here, placed: $placed, problem: $problem)
      .ignoresSafeArea()
      .overlay(alignment: .top) {
        if let problem { Text(problem).padding(14).glassEffect().padding() }
      }
      .overlay(alignment: .bottom) {
        VStack(spacing: 12) {
          if placed {
            Text("Tap the floor to move the car there. Drag it with one finger, turn it with two.")
              .font(.footnote).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
          }
          Picker("Size", selection: $realSize) {
            Text("Real size").tag(true)
            Text("Table size").tag(false)
          }
          .pickerStyle(.segmented)
          HStack {
            Button("Put it where I look", systemImage: "scope") { here += 1 }.disabled(!placed).accessibilityIdentifier("look")
            Spacer()
            Button("Done") { dismiss() }.accessibilityIdentifier("leave-room")
          }
          .buttonStyle(.glass)
        }
        .frame(maxWidth: 480)
        .padding(16)
        .glassEffect(in: .rect(cornerRadius: 26, style: .continuous))
        .padding()
      }
  }
}

private struct Room: UIViewRepresentable {
  let car: CarMeshes
  let states: [String: PartState]
  let realSize: Bool
  /// Counts up to ask for the car where the camera points.
  let here: Int
  @Binding var placed: Bool
  @Binding var problem: LocalizedStringKey?

  func makeCoordinator() -> Keeper { Keeper(self) }

  func makeUIView(context: Context) -> ARView {
    let view = ARView(frame: .zero, cameraMode: .ar, automaticallyConfigureSession: false)
    context.coordinator.start(view)
    return view
  }

  func updateUIView(_ view: ARView, context: Context) { context.coordinator.update(self) }

  static func dismantleUIView(_ view: ARView, coordinator: Keeper) { coordinator.stop() }

  /// Runs the session and places the car.
  @MainActor final class Keeper: NSObject, ARSessionDelegate {
    private var room: Room
    private weak var view: ARView?
    private var anchor: AnchorEntity?
    /// What the fingers move: a box around the car, which is its child.
    private let holder = ModelEntity()
    private let body: CarEntity
    private static let small: Float = 0.12

    init(_ room: Room) {
      self.room = room
      body = CarEntity(room.car, lit: false) // lit by the room itself
      body.show(room.states, picked: nil, moving: false)
      body.root.addChild(Floor.shadow(radius: room.car.shape.radius))
      holder.addChild(body.root)
      let size = body.root.visualBounds(relativeTo: holder)
      holder.collision = CollisionComponent(shapes: [.generateBox(size: size.extents).offsetBy(translation: size.center)])
    }

    func start(_ view: ARView) {
      self.view = view
      view.session.delegate = self
      let coach = ARCoachingOverlayView()
      coach.session = view.session
      coach.goal = .horizontalPlane
      coach.frame = view.bounds
      coach.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      view.addSubview(coach)
      view.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
      view.installGestures([.translation, .rotation], for: holder)
      run()
    }

    private func run() {
      let settings = ARWorldTrackingConfiguration()
      settings.planeDetection = .horizontal
      settings.environmentTexturing = .automatic
      view?.session.run(settings)
    }

    func update(_ new: Room) {
      let old = room
      room = new
      if new.here != old.here { place(at: centre) }
      guard new.realSize != old.realSize, anchor != nil else { return }
      // at its new size it stands elsewhere: on the table looked at, or on the floor and away from the reader
      if place(at: centre) { return }
      var size = holder.transform
      size.scale = .init(repeating: new.realSize ? 1 : Self.small)
      holder.move(to: size, relativeTo: holder.parent, duration: 0.5, timingFunction: .easeInOut)
    }

    func stop() {
      view?.session.pause()
      view?.scene.anchors.removeAll()
      view?.session.delegate = nil
    }

    // MARK: placing

    private static func point(_ place: simd_float4x4) -> SIMD3<Float> { [place.columns.3.x, place.columns.3.y, place.columns.3.z] }

    private var centre: CGPoint { view.map { CGPoint(x: $0.bounds.midX, y: $0.bounds.midY) } ?? .zero }

    @objc private func tapped(_ tap: UITapGestureRecognizer) { place(at: tap.location(in: view)) }

    /// Puts the car on the surface seen at a point of the screen, side on to the reader. Nothing happens where there is none.
    @discardableResult private func place(at point: CGPoint) -> Bool {
      guard let view, let eye = view.session.currentFrame?.camera,
        let hit = view.raycast(from: point, allowing: .existingPlaneGeometry, alignment: .horizontal).first
          ?? view.raycast(from: point, allowing: .estimatedPlane, alignment: .horizontal).first
      else { return false }
      let at = Self.point(eye.transform)
      var spot = Self.point(hit.worldTransform)
      if room.realSize {
        let levels = (view.session.currentFrame?.anchors ?? []).compactMap { ($0 as? ARPlaneAnchor).map { Self.point($0.transform).y } }
        spot = Placing.standing(spot, seenFrom: at, levels: levels)
      }
      if let anchor { view.scene.removeAnchor(anchor) }
      let anchor = AnchorEntity(world: spot)
      let from = at - spot
      holder.transform = Transform(
        scale: .init(repeating: room.realSize ? 1 : Self.small), rotation: simd_quatf(angle: atan2(from.x, from.z) + .pi + 0.45, axis: [0, 1, 0]))
      anchor.addChild(holder)
      view.scene.addAnchor(anchor)
      self.anchor = anchor
      if !room.placed { room.placed = true }
      return true
    }

    // MARK: the session; it calls on the main queue (no delegate queue is set)

    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
      // only once iOS knows where the device is: a car placed earlier ends up anywhere
      guard case .normal = frame.camera.trackingState else { return }
      MainActor.assumeIsolated { if anchor == nil { place(at: centre) } }
    }

    nonisolated func session(_ session: ARSession, didFailWithError error: any Error) {
      let refused = (error as? ARError)?.code == .cameraUnauthorized
      MainActor.assumeIsolated {
        room.problem = refused ? "The app may not use the camera: allow it in the iOS settings." : "The camera stopped. Close this view and open it again."
      }
    }

    nonisolated func sessionInterruptionEnded(_ session: ARSession) { MainActor.assumeIsolated { run() } }
  }
}

/// Where a car of real size stands.
enum Placing {
  /// Far enough to see the whole car, which is more than four metres long.
  static let least: Float = 3.4

  /// `spot` is the surface pointed at. A car stands on the floor, not on the desk in front of it: on the lowest of the
  /// `levels` seen so far. And never around the reader: a spot too near is moved away along the line of sight.
  static func standing(_ spot: SIMD3<Float>, seenFrom eye: SIMD3<Float>, levels: [Float]) -> SIMD3<Float> {
    var to = spot - eye
    let floor = min(spot.y, levels.min() ?? spot.y)
    // the same line of sight, followed down to the floor
    if to.y < -0.05, floor < eye.y { to *= (floor - eye.y) / to.y }
    let flat = SIMD2(to.x, to.z)
    let away = length(flat)
    let direction = away > 0.01 ? flat / away : [0, -1]
    let distance = min(12, max(least, away))
    return [eye.x + direction.x * distance, floor, eye.z + direction.y * distance]
  }
}
