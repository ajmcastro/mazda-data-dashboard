import CarEngine
import Foundation

/// How long a pack takes to load and the dashboard's requests take to answer on this device.
struct Measurement: Encodable, Sendable {
  let load_ms: Int
  /// The car in 3D: its surfaces from the engine, and made ready to draw.
  let model_ms: Int
  let median_ms: Int
  let slowest_ms: Int
  let slowest: String
  let all_ms: Int
  let memory_mb: Int
  let peak_mb: Int

  /// What the pages ask for, without a period: the most data each can read.
  private static let requests = [
    "span", "garage", "overview", "trends/monthly", "trends/change-points", "odometer/daily", "fuel/monthly",
    "fuel/refuels", "service-log", "status/tire-forecast", "forecast", "forecast/month", "day", "obd/trips",
    "trips/pattern", "trips/routines", "trips/segments", "status/timeline", "status/tires", "doors/timeline",
    "warnings/frequency", "warnings/daily", "warnings/episodes", "activity/pattern", "status/occupancy",
    "status/unusual", "data/health", "dtcs/frequency", "dtcs/comeback", "dtcs/frame-voltage", "alerts",
    "diag/reports", "diag/history", "status/car-warnings",
  ]

  @MainActor static func run(_ engine: CarEngine, pack: Data) async throws -> Measurement {
    let clock = ContinuousClock()
    let load = try await clock.measure { try await engine.load(pack: pack) }
    var times: [(ms: Int, path: String)] = []
    for path in requests {
      var status = 0
      let time = try await clock.measure { status = try await engine.get("/api/\(path)").status }
      guard status == 200 else { throw CarEngine.Failure(message: "\(path) answered \(status)") }
      times.append((time.milliseconds, path))
    }
    let model = try await clock.measure {
      let (shape, surface): (CarShape, CarEngine.Surface) = try await engine.model(own: true)
      _ = try await CarMeshes(shape, surface)
    }
    let memory = memoryMB()
    times.sort { $0.ms < $1.ms }
    return Measurement(
      load_ms: load.milliseconds, model_ms: model.milliseconds, median_ms: times[times.count / 2].ms, slowest_ms: times.last!.ms,
      slowest: times.last!.path, all_ms: times.reduce(0) { $0 + $1.ms }, memory_mb: memory.now, peak_mb: memory.peak)
  }

  /// Prints the figures of every demo car, and of a pack put at `tmp/measure.cx5pack` in the app's folder, then quits.
  @MainActor static func report() async {
    var packs: [(name: String, read: () throws -> Data)] = DemoCar.allCases.map { car in (car.rawValue, { try car.pack() }) }
    let extra = URL.temporaryDirectory.appending(path: "measure.cx5pack")
    if FileManager.default.fileExists(atPath: extra.path(percentEncoded: false)) { packs.append(("extra", { try Data(contentsOf: extra) })) }
    for pack in packs {
      do {
        let result = try await run(CarEngine(), pack: pack.read())
        print("MEASURE \(pack.name) \(String(decoding: try JSONEncoder().encode(result), as: UTF8.self))")
      } catch {
        print("MEASURE \(pack.name) failed: \(error.localizedDescription)")
      }
    }
    try? FileManager.default.removeItem(at: extra)
    exit(0)
  }

  /// The memory iOS counts against the app: now, and the most since it started.
  private static func memoryMB() -> (now: Int, peak: Int) {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size)
    let status = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return status == KERN_SUCCESS ? (Int(info.phys_footprint >> 20), Int(info.ledger_phys_footprint_peak >> 20)) : (-1, -1)
  }
}

extension Duration {
  fileprivate var milliseconds: Int { Int((self / .milliseconds(1)).rounded()) }
}
