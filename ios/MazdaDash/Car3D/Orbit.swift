import simd

/// Where the camera is: it circles the car on a sphere. The limits and the angle of view are those of the web
/// (`frontend/src/car3d/orbit.ts`, `scene.ts`); the fixed views stand a little closer, as no labels need room here.
struct Orbit: Equatable {
  /// Around the vertical axis: 0 in front of the car, a quarter turn at its right side.
  var azimuth: Float
  /// Down from straight above.
  var polar: Float
  /// In radii of the car.
  var distance: Float

  enum View: CaseIterable { case front, side, rear, top }

  static func view(_ view: View) -> Orbit {
    switch view {
    case .front: Orbit(azimuth: -0.7, polar: 1.16, distance: 2.6)
    case .side: Orbit(azimuth: -.pi / 2, polar: 1.38, distance: 2.6)
    case .rear: Orbit(azimuth: .pi - 0.7, polar: 1.16, distance: 2.6)
    case .top: Orbit(azimuth: -.pi / 2, polar: 0.12, distance: 2.9)
    }
  }

  func dragged(_ dx: Float, _ dy: Float) -> Orbit {
    Orbit(azimuth: azimuth + dx * 0.008, polar: polar - dy * 0.006, distance: distance).clamped
  }

  func zoomed(_ factor: Float) -> Orbit {
    Orbit(azimuth: azimuth, polar: polar, distance: distance * factor).clamped
  }

  /// Never under the ground, never straight down, never inside the car.
  var clamped: Orbit {
    Orbit(azimuth: azimuth, polar: min(1.5, max(0.12, polar)), distance: min(5.2, max(1.9, distance)))
  }

  /// Part of the way to another view, turning the short way round.
  func mixed(with other: Orbit, _ t: Float) -> Orbit {
    let k = t * t * (3 - 2 * t)
    let turn = (other.azimuth - azimuth).remainder(dividingBy: 2 * .pi)
    return Orbit(
      azimuth: azimuth + turn * k, polar: polar + (other.polar - polar) * k, distance: distance + (other.distance - distance) * k)
  }
}

/// The camera for an orbit and a size of view: it places the entity, and says where a point of the car is on screen.
struct Lens {
  let position, centre: SIMD3<Float>
  /// The vertical angle of view; it opens up on a view narrower than 3:2, so the car's length still fits across.
  let angle: Float
  private let right, up, forward: SIMD3<Float>
  private let width, height: Float

  init(_ orbit: Orbit, centre: SIMD3<Float>, radius: Float, width: Float, height: Float) {
    let distance = orbit.distance * radius
    let offset = SIMD3(sin(orbit.polar) * cos(orbit.azimuth), cos(orbit.polar), sin(orbit.polar) * sin(orbit.azimuth))
    position = centre + offset * distance
    self.centre = centre
    self.width = max(1, width)
    self.height = max(1, height)
    angle = 2 * atan(tan(.pi / 12) * max(1, 1.5 * self.height / self.width))
    forward = -offset
    right = normalize(cross(forward, [0, 1, 0]))
    up = cross(right, forward)
  }

  /// The point on screen, from the top left.
  func place(_ point: SIMD3<Float>) -> SIMD2<Float> {
    let from = point - position
    let scale = height / 2 / tan(angle / 2) / max(0.01, dot(from, forward))
    return [width / 2 + dot(from, right) * scale, height / 2 - dot(from, up) * scale]
  }

  /// The direction from the camera through a point on screen.
  private func ray(_ point: SIMD2<Float>) -> SIMD3<Float> {
    let scale = tan(angle / 2) / (height / 2)
    return normalize(forward + right * ((point.x - width / 2) * scale) + up * ((height / 2 - point.y) * scale))
  }

  /// The part under a point on screen: the nearest box the line of sight goes through, of the parts turned towards the
  /// reader (the body has no box, so a part of the far side could be hit through it).
  func part(at point: SIMD2<Float>, of shape: CarShape, boxes: [String: (min: SIMD3<Float>, max: SIMD3<Float>)]) -> String? {
    let direction = ray(point)
    func reach(_ box: (min: SIMD3<Float>, max: SIMD3<Float>)) -> Float? {
      let a = (box.min - position) / direction, b = (box.max - position) / direction
      let near = simd_min(a, b).max(), far = simd_max(a, b).min()
      return near <= far && far > 0 ? near : nil
    }
    return shape.anchors.compactMap { anchor in
      sees(anchor) ? boxes[anchor.id].flatMap(reach).map { (anchor.id, $0) } : nil
    }.min { $0.1 < $1.1 }?.0
  }

  /// Whether a point of the surface is turned towards the camera.
  func sees(_ anchor: CarShape.Anchor) -> Bool {
    anchor.normal.map { dot($0, position - anchor.at) > 0 } ?? true
  }
}
