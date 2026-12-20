// swift-tools-version: 6.0
import PackageDescription

// The data engine of the native apps (PLAN.md M86): the phone app's TypeScript engine in JavaScriptCore on native
// DuckDB. Two of its files are made, not committed: `make ios-duckdb` (once) and `make ios-engine`.
let package = Package(
  name: "CarEngine",
  platforms: [.iOS("27.0")],
  products: [.library(name: "CarEngine", targets: ["CarEngine"])],
  targets: [
    .binaryTarget(name: "CDuckDB", path: "Frameworks/DuckDB.xcframework"),
    .target(name: "CarEngine", dependencies: ["CDuckDB"], resources: [.process("Resources")]),
  ]
)
