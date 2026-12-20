import Foundation

/// One thread that runs the engine's work in order. JavaScriptCore and the database are only ever used there.
/// It is a thread of its own, not a dispatch queue, for its stack: the views are nested deeply and DuckDB plans
/// them recursively, which the 512 KB of a queue's thread may not leave room for.
final class Worker: Sendable {
  /// What the thread holds, so that the worker itself can go away and stop it.
  private final class Queue: @unchecked Sendable {
    let condition = NSCondition()
    var jobs: [() -> Void] = []
    var stopped = false

    /// The next job; nil when the worker is gone and everything asked of it is done.
    func next() -> (() -> Void)? {
      condition.lock()
      defer { condition.unlock() }
      while jobs.isEmpty && !stopped { condition.wait() }
      return jobs.isEmpty ? nil : jobs.removeFirst()
    }
  }

  private let queue = Queue()

  init(name: String, stackSize: Int = 16 << 20) {
    let thread = Thread { [queue] in
      while let job = queue.next() { autoreleasepool { job() } }
    }
    thread.name = name
    thread.stackSize = stackSize
    thread.qualityOfService = .userInitiated
    thread.start()
  }

  deinit {
    queue.condition.lock()
    queue.stopped = true
    queue.condition.signal()
    queue.condition.unlock()
  }

  func run(_ job: @escaping @Sendable () -> Void) {
    queue.condition.lock()
    queue.jobs.append(job)
    queue.condition.signal()
    queue.condition.unlock()
  }
}
