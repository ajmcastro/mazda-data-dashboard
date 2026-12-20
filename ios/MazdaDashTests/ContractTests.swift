import CarEngine
import Foundation
import Testing

/// The native engine must answer every request exactly like the Python API did on the sample data. `make
/// ios-test` records the answers (the same ones `make mobile-test` replays) and copies them here.
@Suite(.serialized)
struct ContractTests {
  private final class Here {}

  static let models = ["cx5", "cx60", "mx5"]

  @Test(arguments: models)
  func answersLikeThePythonAPI(model: String) async throws {
    let golden = try file("\(model)-golden", "json")
    let cases = try #require(try JSONSerialization.jsonObject(with: golden) as? [[String: Any]])
    #expect(cases.count > 300)

    let engine = CarEngine()
    let manifest = try await engine.load(pack: file("\(model)-sample", "cx5pack"), now: "2026-07-01T12:00:00Z")
    let loaded = try JSONSerialization.jsonObject(with: manifest) as? [String: Any]
    #expect((loaded?["model"] as? [String: Any])?["id"] as? String == model)

    // order matters: the acknowledge requests at the end change state, exactly as they did in Python
    var wrong = 0
    for item in cases {
      let method = try #require(item["method"] as? String)
      let url = try #require(item["url"] as? String)
      let answer = try await engine.request(method, url)
      let body = try JSONSerialization.jsonObject(with: answer.body, options: .fragmentsAllowed)
      let problem =
        answer.status != item["status"] as? Int
        ? "status \(answer.status)" : difference(item["body"] ?? NSNull(), normalised(body))
      if let problem {
        wrong += 1
        if wrong <= 10 { Issue.record("\(model) \(method) \(url): \(problem)") }
      }
    }
    #expect(wrong == 0, "\(wrong) of \(cases.count) answers differ")
  }

  @Test func refusesAFileThatIsNotAPack() async {
    await #expect(throws: CarEngine.Failure.self) { try await CarEngine().load(pack: Data("no".utf8)) }
  }

  @Test func refusesADamagedPack() async throws {
    var pack = try file("cx5-sample", "cx5pack")
    pack[pack.count / 2] ^= 0xFF
    let damaged = pack
    await #expect(throws: CarEngine.Failure.self) { try await CarEngine().load(pack: damaged) }
  }

  @Test func aSecondPackReplacesTheFirst() async throws {
    let engine = CarEngine()
    for model in ["cx5", "mx5", "cx5"] {
      try await engine.load(pack: file("\(model)-sample", "cx5pack"))
      let other = model == "cx5" ? "mx5" : "cx5"
      #expect(try await engine.get("/api/span?model=\(model)").status == 200)
      #expect(try await engine.get("/api/span?model=\(other)").status == 404)
    }
  }

  private func file(_ name: String, _ type: String) throws -> Data {
    let url = try #require(
      Bundle(for: Here.self).url(forResource: name, withExtension: type), "\(name) is missing: run make ios-test")
    return try Data(contentsOf: url)
  }
}

/// The same rules as `mobile/test/support/compare.ts`: exact except for a tiny tolerance on numbers.
private func difference(_ expected: Any, _ actual: Any, at path: String = "$") -> String? {
  if let e = expected as? [Any], let a = actual as? [Any] {
    if e.count != a.count { return "\(path): expected \(e.count) items, got \(a.count)" }
    return zip(e, a).enumerated().lazy.compactMap { difference($1.0, $1.1, at: "\(path)[\($0)]") }.first
  }
  if let e = expected as? [String: Any], let a = actual as? [String: Any] {
    if Set(e.keys) != Set(a.keys) { return "\(path): fields \(Set(e.keys).symmetricDifference(a.keys).sorted())" }
    return e.keys.sorted().lazy.compactMap { difference(e[$0]!, a[$0]!, at: "\(path).\($0)") }.first
  }
  if let e = number(expected), let a = number(actual) {
    let same = abs(e - a) <= 1e-9 * max(1, abs(e), abs(a))
    return same ? nil : "\(path): expected \(e), got \(a)"
  }
  let same =
    switch (expected, actual) {
    case is (NSNull, NSNull): true
    case (let e as String, let a as String): e == a
    default: number(expected) == nil && number(actual) == nil && (expected as? Bool).map { $0 == actual as? Bool } ?? false
    }
  return same ? nil : "\(path): expected \(expected), got \(actual)"
}

/// A JSON number, and not a boolean (Foundation uses one class for both).
private func number(_ value: Any) -> Double? {
  guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
  return value.doubleValue
}

private func normalised(_ body: Any) -> Any {
  if let list = body as? [Any] { return list.map(normalised) }
  guard let object = body as? [String: Any] else { return body }
  if object["detail"] is [Any] { return ["detail": "<validation>"] }
  return object.reduce(into: [String: Any]()) { out, entry in
    let done = entry.key == "acknowledged_at" && !(entry.value is NSNull)
    out[entry.key] = done ? "<now>" : normalised(entry.value)
  }
}
