import CarEngine
import Foundation
import Testing
import simd

@testable import MazdaDash

/// The car in 3D: the shared surfaces become meshes, and a tap finds the part it is on.
@MainActor
struct Car3DTests {
  private func car(_ demo: DemoCar = .cx5) async throws -> CarMeshes {
    let engine = CarEngine()
    try await engine.load(pack: demo.pack())
    let (shape, surface): (CarShape, CarEngine.Surface) = try await engine.model(own: true)
    #expect(!shape.own)  // the demo packs never hold a bought model
    return try await CarMeshes(shape, surface)
  }

  @Test(arguments: DemoCar.allCases)
  func everyDemoCarCanBeDrawn(demo: DemoCar) async throws {
    let car = try await car(demo)
    #expect(car.boxes["wheel_fl"] != nil && car.boxes["hood"] != nil)
    #expect((car.boxes["door_rear_left"] == nil) == (demo == .mx5))
    let entity = CarEntity(car)
    entity.show(["door_driver": .open, "trunk": .attention, "hood": .unknown], picked: "hood", moving: false)
    let size = entity.root.visualBounds(relativeTo: nil).extents
    #expect(size.x > 3.5 && size.x < 5.5 && size.z > 1.6)
  }

  @Test func aTapFindsThePartThatFacesTheReader() async throws {
    let car = try await car()
    for view in Orbit.View.allCases {
      let lens = Lens(.view(view), centre: car.shape.centre, radius: car.shape.radius, width: 390, height: 330)
      for anchor in car.shape.anchors where car.boxes[anchor.id] != nil && lens.sees(anchor) {
        let at = lens.place(anchor.at)
        #expect(at.x > 0 && at.x < 390 && at.y > 0 && at.y < 330, "\(anchor.id) is off the \(view) view")
        // what is in front of it may be hit instead, but never a part that looks away
        let hit = lens.part(at: at, of: car.shape, boxes: car.boxes)
        #expect(car.shape.anchors.contains { $0.id == hit && lens.sees($0) })
      }
      #expect(lens.part(at: [2, 2], of: car.shape, boxes: car.boxes) == nil)
    }
    let side = Lens(.view(.side), centre: car.shape.centre, radius: car.shape.radius, width: 390, height: 330)
    for id in ["wheel_fl", "wheel_rl", "door_driver", "door_rear_left"] {
      let anchor = try #require(car.shape.anchors.first { $0.id == id })
      #expect(side.part(at: side.place(anchor.at), of: car.shape, boxes: car.boxes) == id)
    }
  }

  @Test func aRealSizeCarStandsOnTheFloorAndAwayFromTheReader() {
    let eye: SIMD3<Float> = [0, 1.5, 0]
    // pointing at a desk half a metre away, with the floor seen before
    let desk = Placing.standing([0, 0.75, -0.5], seenFrom: eye, levels: [0.75, 0])
    #expect(desk == [0, 0, -Placing.least])
    // far enough already: exactly where one points
    let far = Placing.standing([3, 0, -4], seenFrom: eye, levels: [0])
    #expect(length(far - [3, 0, -4]) < 0.001)
    // nearly level: not at the horizon
    #expect(Placing.standing([0, 1.4, -20], seenFrom: eye, levels: [0]).z == -12)
    // straight down, and nothing else known
    #expect(Placing.standing([0, 0, 0], seenFrom: eye, levels: []) == [0, 0, -Placing.least])
  }

  @Test func theCameraTurnsTheShortWayAndStaysOutsideTheCar() {
    let a = Orbit(azimuth: 3, polar: 1, distance: 3), b = Orbit(azimuth: -3, polar: 1, distance: 3)
    #expect(abs(a.mixed(with: b, 0.5).azimuth - .pi) < 0.01)
    #expect(a.zoomed(0.01).distance == 1.9 && a.dragged(0, 10_000).polar == 0.12)
  }
}
