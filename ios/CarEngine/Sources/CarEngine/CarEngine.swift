import CryptoKit
import Foundation
import JavaScriptCore

/// The dashboard's API on the device: the same requests and answers as the Python API, from a data pack.
///
/// The work is done by the phone app's TypeScript engine (`mobile/src/engine/`, bundled by `make ios-engine`) in
/// JavaScriptCore; this class gives it a database (native DuckDB, in memory) and nothing else. It makes no
/// network request: the extensions it needs are compiled in and downloading others is switched off.
public final class CarEngine: Sendable {
  public struct Response: Sendable {
    public let status: Int
    /// The JSON of the answer.
    public let body: Data
  }

  public struct Failure: LocalizedError, Sendable {
    public init(message: String) { self.message = message }
    public let message: String
    public var errorDescription: String? { message }
  }

  private let worker = Worker(name: "car-engine")
  private let host: EngineHost

  /// `acks`: the folder where acknowledgements made on this device are kept (one file per car).
  public init(acks: URL? = nil) {
    host = EngineHost(acks: acks)
  }

  /// Replaces the loaded data by a pack's (`*.cx5pack`); returns the pack's manifest as JSON. `now` fixes the
  /// clock, for tests.
  @discardableResult
  public func load(pack: Data, now: String? = nil) async throws -> Data {
    let json = try await call("load") { context in
      [try EngineHost.bytes(pack, in: context), now as Any? ?? NSNull()]
    }
    return Data(json.utf8)
  }

  /// One request, e.g. `get("/api/overview?from=2026-06-01&to=2026-06-30")`.
  public func get(_ url: String) async throws -> Response {
    try await request("GET", url)
  }

  public func request(_ method: String, _ url: String) async throws -> Response {
    let json = try await call("handle") { _ in [method, url] }
    let answer = try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any]
    guard let status = answer?["status"] as? Int else { throw Failure(message: "The engine gave no answer") }
    let body = try JSONSerialization.data(withJSONObject: answer?["body"] ?? NSNull(), options: .fragmentsAllowed)
    return Response(status: status, body: body)
  }

  /// A screen of the app, ready to draw (`mobile/native/screens.ts`). `reader` is the language and the units, `input`
  /// what the screen needs; both are encoded as JSON.
  public func screen<Screen: Decodable & Sendable>(
    _ name: String, reader: some Encodable & Sendable, input: some Encodable & Sendable, as _: Screen.Type = Screen.self
  ) async throws -> Screen {
    let encoder = JSONEncoder()
    let texts = [try encoder.encode(reader), try encoder.encode(input)].map { String(decoding: $0, as: UTF8.self) }
    let json = try await call("screen") { _ in [name] + texts }
    return try JSONDecoder().decode(Screen.self, from: Data(json.utf8))
  }

  /// Triangles: three numbers per vertex, three indices per triangle.
  public struct Surface: Sendable {
    public let positions: Data
    public let normals: Data
    public let indices: Data
  }

  /// The loaded car in 3D (`mobile/native/model3d.ts`): what its pieces are, and their triangles. With `own`, the owner's
  /// own model when the data pack has one.
  public func model<Model: Decodable & Sendable>(own: Bool, as _: Model.Type = Model.self) async throws -> (Model, Surface) {
    let (json, surface) = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<(String, Surface), any Error>) in
      worker.run { [host] in
        do {
          _ = try host.start()
          host.call("model", [own]) { result in
            switch (result, host.takeSurface()) {
            case (.success(let json), let surface?): continuation.resume(returning: (json, surface))
            case (.failure(let error), _): continuation.resume(throwing: error)
            case (.success, nil): continuation.resume(throwing: Failure(message: "The car has no surface"))
            }
          }
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
    return (try JSONDecoder().decode(Model.self, from: Data(json.utf8)), surface)
  }

  private func call(
    _ name: String, _ arguments: @escaping @Sendable (JSContext) throws -> [Any]
  ) async throws -> String {
    try await withCheckedThrowingContinuation { continuation in
      worker.run { [host] in
        do {
          let context = try host.start()
          host.call(name, try arguments(context)) { continuation.resume(with: $0) }
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }
}

/// The JavaScript context and the database. Only used on the engine's worker thread.
private final class EngineHost: @unchecked Sendable {
  private var context: JSContext?
  private var database: Database?
  private var files: URL?
  private var surface: CarEngine.Surface?
  private let acks: URL?

  init(acks: URL?) { self.acks = acks }

  private func ackFile(_ model: String) -> URL? {
    let safe = String(model.map { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") ? $0 : "_" })
    return acks?.appending(path: "\(safe).json")
  }

  /// The triangles the last `model` call handed over.
  func takeSurface() -> CarEngine.Surface? {
    defer { surface = nil }
    return surface
  }

  deinit {
    if let files { try? FileManager.default.removeItem(at: files) }
  }

  /// Starts both on first use.
  func start() throws -> JSContext {
    if let context { return context }
    let files = FileManager.default.temporaryDirectory.appending(path: "car-engine-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: files, withIntermediateDirectories: true)
    let database = try Database()
    let folder = files.path(percentEncoded: false).replacingOccurrences(of: "'", with: "''")
    for setting in [
      "autoinstall_known_extensions = false", "autoload_known_extensions = false",
      "temp_directory = '\(folder)'", "file_search_path = '\(folder)'",
    ] {
      try database.query("SET \(setting)")
    }
    guard let context = JSContext() else { throw CarEngine.Failure(message: "JavaScriptCore did not start") }
    self.files = files
    self.database = database
    context.exceptionHandler = { context, error in context?.exception = error }

    let query: @convention(block) (String) -> String = { [weak self] sql in
      self?.attempt { try database.query(sql) } ?? ""
    }
    let write: @convention(block) (String, JSValue) -> Void = { [weak self] name, bytes in
      self?.attempt { try Self.data(bytes).write(to: files.appending(path: name)) }
    }
    let remove: @convention(block) (String) -> Void = { [weak self] name in
      self?.attempt { try FileManager.default.removeItem(at: files.appending(path: name)) }
    }
    let sha256: @convention(block) (JSValue) -> [Int] = { bytes in
      SHA256.hash(data: Self.data(bytes)).map { Int($0) }
    }
    let surface: @convention(block) (JSValue, JSValue, JSValue) -> Void = { [weak self] positions, normals, indices in
      self?.surface = .init(positions: Self.data(positions), normals: Self.data(normals), indices: Self.data(indices))
    }
    let loadAcks: @convention(block) (String) -> String = { [weak self] model in
      self?.ackFile(model).flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? "{}"
    }
    let saveAck: @convention(block) (String, String, String) -> Void = { [weak self] model, key, at in
      guard let self, let file = self.ackFile(model) else { return }
      self.attempt {
        var all = (try? JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: String]) ?? [:]
        all[key] = at
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: all, options: .sortedKeys).write(to: file, options: [.atomic, .completeFileProtection])
      }
    }
    let host = JSValue(newObjectIn: context)!
    host.setObject(loadAcks, forKeyedSubscript: "acks" as NSString)
    host.setObject(saveAck, forKeyedSubscript: "saveAck" as NSString)
    host.setObject(surface, forKeyedSubscript: "surface" as NSString)
    host.setObject(query, forKeyedSubscript: "query" as NSString)
    host.setObject(write, forKeyedSubscript: "writeFile" as NSString)
    host.setObject(remove, forKeyedSubscript: "removeFile" as NSString)
    host.setObject(sha256, forKeyedSubscript: "sha256" as NSString)
    context.setObject(host, forKeyedSubscript: "host" as NSString)

    guard let script = Bundle.module.url(forResource: "engine", withExtension: "js") else {
      throw CarEngine.Failure(message: "engine.js is missing: run make ios-engine")
    }
    context.evaluateScript(try String(contentsOf: script, encoding: .utf8), withSourceURL: script)
    if let error = context.exception { throw CarEngine.Failure(message: "engine.js: \(error)") }
    self.context = context
    return context
  }

  /// Calls `carEngine.<name>(…arguments, done, failed)`. The database answers at once, so the promise behind it has
  /// settled when the call returns; one that has not would otherwise leave the caller waiting for ever.
  func call(_ name: String, _ arguments: [Any], _ finish: (Result<String, any Error>) -> Void) {
    var result: Result<String, any Error>?
    let done: @convention(block) (String) -> Void = { result = .success($0) }
    let failed: @convention(block) (String) -> Void = { result = .failure(CarEngine.Failure(message: $0)) }
    let callbacks: [Any] = [JSValue(object: done, in: context)!, JSValue(object: failed, in: context)!]
    context?.exception = nil
    context?.objectForKeyedSubscript("carEngine").invokeMethod(name, withArguments: arguments + callbacks)
    let thrown = context?.exception.map { $0.toString() ?? "unknown error" }
    finish(result ?? .failure(CarEngine.Failure(message: thrown ?? "The engine did not finish")))
  }

  /// Runs a native step for JavaScript; its error becomes a JavaScript exception there.
  private func attempt<T>(_ body: () throws -> T) -> T? {
    do { return try body() } catch {
      if let context = JSContext.current() {
        context.exception = JSValue(newErrorFromMessage: error.localizedDescription, in: context)
      }
      return nil
    }
  }

  /// A `Uint8Array` holding a copy of the data.
  static func bytes(_ data: Data, in context: JSContext) throws -> JSValue {
    guard let array = context.objectForKeyedSubscript("Uint8Array").construct(withArguments: [data.count]) else {
      throw CarEngine.Failure(message: "No memory for the data pack")
    }
    if let target = JSObjectGetTypedArrayBytesPtr(context.jsGlobalContextRef, array.jsValueRef, nil) {
      data.copyBytes(to: target.assumingMemoryBound(to: UInt8.self), count: data.count)
    }
    return array
  }

  /// The bytes of a `Uint8Array`, which may be a part of a larger buffer.
  static func data(_ array: JSValue) -> Data {
    let context = array.context.jsGlobalContextRef
    let count = JSObjectGetTypedArrayByteLength(context, array.jsValueRef, nil)
    guard count > 0, let start = JSObjectGetTypedArrayBytesPtr(context, array.jsValueRef, nil) else { return Data() }
    return Data(bytes: start, count: count)
  }
}
