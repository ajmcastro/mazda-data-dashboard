import CarEngine
import RealityKit
import SwiftUI

/// A car's surfaces, ready for the screen. Made once per car and shared by every view of it.
@MainActor
final class CarMeshes: Identifiable {
  let id = UUID()

  /// What makes two pieces one: the same material, part, and whether they take its state.
  fileprivate struct Look: Hashable {
    let role: CarShape.Role
    let state: Bool
    let part: String?
  }

  let shape: CarShape
  /// The box around each part that can be picked, closed.
  let boxes: [String: (min: SIMD3<Float>, max: SIMD3<Float>)]
  fileprivate let meshes: [(look: Look, mesh: MeshResource)]
  fileprivate let light: EnvironmentResource?

  init(_ shape: CarShape, _ surface: CarEngine.Surface) async throws {
    self.shape = shape
    // pieces of one part that look the same become one mesh: every mesh costs time to make and to draw
    var alike: [Look: [MeshDescriptor]] = [:]
    for piece in shape.pieces {
      var mesh = MeshDescriptor()
      let vertices = piece.vertexStart..<piece.vertexStart + piece.vertexCount
      mesh.positions = MeshBuffer(Self.vectors(surface.positions, vertices))
      mesh.normals = MeshBuffer(Self.vectors(surface.normals, vertices))
      mesh.primitives = .triangles(
        surface.indices.withUnsafeBytes { Array($0.bindMemory(to: UInt32.self)[piece.indexStart..<piece.indexStart + piece.indexCount]) })
      alike[Look(role: piece.role, state: piece.state, part: piece.part), default: []].append(mesh)
    }
    var made: [(look: Look, mesh: MeshResource)] = []
    for (look, descriptors) in alike { made.append((look, try MeshResource.generate(from: descriptors))) }
    meshes = made
    var boxes: [String: (min: SIMD3<Float>, max: SIMD3<Float>)] = [:]
    let hinges = Dictionary(uniqueKeysWithValues: shape.parts.map { ($0.id, $0.hinge) })
    for (look, mesh) in made {
      guard look.state, let part = look.part, let hinge = hinges[part] else { continue }
      // a little room around thin panels
      let low = mesh.bounds.min + hinge - 0.03, high = mesh.bounds.max + hinge + 0.03
      boxes[part] = boxes[part].map { (simd_min($0.min, low), simd_max($0.max, high)) } ?? (low, high)
    }
    self.boxes = boxes
    light = await Studio.light.value
  }

  private static func vectors(_ data: Data, _ range: Range<Int>) -> [SIMD3<Float>] {
    data.withUnsafeBytes { bytes in
      let all = bytes.bindMemory(to: Float.self)
      return range.map { SIMD3(all[$0 * 3], all[$0 * 3 + 1], all[$0 * 3 + 2]) }
    }
  }
}

/// The car as RealityKit draws it: its parts in groups that turn about their hinges, coloured by their state.
@MainActor
final class CarEntity {
  let root = Entity()
  private let shape: CarShape
  private var parts: [String: Entity] = [:]
  private var pieces: [(entity: ModelEntity, look: CarMeshes.Look)] = []
  private var shown: [String: PartState] = [:]

  init(_ car: CarMeshes, lit: Bool = true) {
    shape = car.shape
    for part in car.shape.parts {
      let group = Entity()
      group.name = part.id
      group.position = part.hinge
      root.addChild(group)
      parts[part.id] = group
    }
    for (look, mesh) in car.meshes {
      let entity = ModelEntity(mesh: mesh, materials: [Paint.material(look.role)])
      (look.part.flatMap { parts[$0] } ?? root).addChild(entity)
      pieces.append((entity, look))
    }
    if lit, let light = car.light {
      root.components.set(ImageBasedLightComponent(source: .single(light), intensityExponent: 1.5))
      for (entity, _) in pieces { entity.components.set(ImageBasedLightReceiverComponent(imageBasedLight: root)) }
    }
  }

  /// Colours every part by its state and opens what is open. `picked` is told apart by a glow.
  func show(_ states: [String: PartState], picked: String?, moving: Bool) {
    for (entity, look) in pieces {
      let state = look.part.flatMap { states[$0] } ?? .absent
      entity.model?.materials = [Paint.material(look.role, look.state ? state : .absent, picked: look.state && look.part == picked && picked != nil)]
    }
    for part in shape.parts {
      guard let entity = parts[part.id], let open = part.open else { continue }
      let isOpen = states[part.id] == .open
      guard isOpen != (shown[part.id] == .open) else { continue }
      var place = entity.transform
      place.rotation = isOpen ? simd_quatf(angle: open.angle, axis: open.axis) : simd_quatf(angle: 0, axis: open.axis)
      if moving { entity.move(to: place, relativeTo: entity.parent, duration: 0.6, timingFunction: .easeInOut) } else { entity.transform = place }
    }
    shown = states
  }
}

/// What the car is made of. Neutral, as everywhere: red and amber are the states "check" and "open".
@MainActor
private enum Paint {
  static func material(_ role: CarShape.Role, _ state: PartState = .absent, picked: Bool = false) -> RealityKit.Material {
    var m = PhysicallyBasedMaterial()
    m.faceCulling = .none // thin panels are seen from both sides
    func look(_ white: CGFloat, metal: Float, rough: Float, coat: Float = 0) {
      m.baseColor = .init(tint: UIColor(red: white, green: white * 1.015, blue: white * 1.04, alpha: 1))
      m.metallic = .init(floatLiteral: metal)
      m.roughness = .init(floatLiteral: rough)
      m.clearcoat = .init(floatLiteral: coat)
      m.clearcoatRoughness = 0.04
    }
    switch role {
    case .body: look(0.62, metal: 0.55, rough: 0.34, coat: 1)
    case .panel: look(0.66, metal: 0.55, rough: 0.34, coat: 1)
    case .glass:
      look(0.03, metal: 0, rough: 0.04)
      m.blending = .transparent(opacity: 0.62)
    case .hub, .lamp: look(0.8, metal: 0.6, rough: 0.2, coat: 1)
    case .trim: look(0.07, metal: 0, rough: 0.55)
    case .tire: look(0.06, metal: 0, rough: 0.8)
    }
    switch state {
    case .attention: m.baseColor = .init(tint: UIColor(red: 0.8, green: 0.03, blue: 0.07, alpha: 1))
    case .open: m.baseColor = .init(tint: UIColor(red: 0.95, green: 0.5, blue: 0.03, alpha: 1))
    case .unknown: m.blending = .transparent(opacity: 0.25)
    case .ok, .absent: break
    }
    if picked {
      m.emissiveColor = .init(color: UIColor(red: 0.35, green: 0.55, blue: 0.8, alpha: 1))
      m.emissiveIntensity = 0.5
    }
    return m
  }
}

/// The light of a photo studio, drawn instead of shipped: a dark room with a long soft light above and one at each side.
private enum Studio {
  /// Made once: it is the same for every car and takes longer than the car itself.
  @MainActor static let light = Task { try? await make() }

  @MainActor private static func make() async throws -> EnvironmentResource {
    let size = CGSize(width: 512, height: 256)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
      let cg = context.cgContext
      let space = CGColorSpaceCreateDeviceRGB()
      let room = CGGradient(
        colorsSpace: space,
        colors: [UIColor(white: 0.75, alpha: 1), UIColor(white: 0.42, alpha: 1), UIColor(white: 0.16, alpha: 1), UIColor(white: 0.1, alpha: 1)].map(\.cgColor) as CFArray,
        locations: [0, 0.45, 0.55, 1])!
      cg.drawLinearGradient(room, start: .zero, end: CGPoint(x: 0, y: size.height), options: [])
      cg.setShadow(offset: .zero, blur: 18, color: UIColor.white.cgColor)
      UIColor.white.setFill()
      cg.fill(CGRect(x: 0, y: 28, width: 512, height: 26))
      for x in [70.0, 326.0] { cg.fill(CGRect(x: x, y: 74, width: 116, height: 30)) }
    }
    return try await EnvironmentResource(equirectangular: image.cgImage!, withName: "studio")
  }
}

/// The soft shadow under the car.
@MainActor
enum Floor {
  static func shadow(radius: Float) -> Entity {
    let image = UIGraphicsImageRenderer(size: CGSize(width: 256, height: 128)).image { context in
      let colors = [UIColor.black.withAlphaComponent(0.6), UIColor.black.withAlphaComponent(0.3), UIColor.black.withAlphaComponent(0)].map(\.cgColor)
      let fade = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors as CFArray, locations: [0, 0.55, 1])!
      context.cgContext.scaleBy(x: 1, y: 0.5)
      context.cgContext.drawRadialGradient(
        fade, startCenter: CGPoint(x: 128, y: 128), startRadius: 0, endCenter: CGPoint(x: 128, y: 128), endRadius: 120, options: [])
    }
    var material = UnlitMaterial(color: .white)
    if let cg = image.cgImage, let texture = try? TextureResource(image: cg, options: .init(semantic: .color)) {
      material.color = .init(tint: .white, texture: .init(texture))
      material.blending = .transparent(opacity: 1.0)
    }
    let plane = ModelEntity(mesh: .generatePlane(width: radius * 2.1, depth: radius * 1.05), materials: [material])
    plane.position.y = 0.002
    return plane
  }
}
