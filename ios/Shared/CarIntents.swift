import AppIntents
import Foundation

/// A car for Siri, Shortcuts and the choice of a widget: one of the cars whose summary the app wrote.
struct CarChoice: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Car"
  static let defaultQuery = CarQuery()
  let id: String
  let name: String
  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct CarQuery: EntityQuery {
  func entities(for identifiers: [String]) async throws -> [CarChoice] {
    SummaryShelf.read().cars.filter { identifiers.contains($0.id) }.map { CarChoice(id: $0.id, name: $0.car.name) }
  }
  func suggestedEntities() async throws -> [CarChoice] {
    SummaryShelf.read().cars.map { CarChoice(id: $0.id, name: $0.car.name) }
  }
  func defaultResult() async -> CarChoice? {
    SummaryShelf.read().car(nil).map { CarChoice(id: $0.id, name: $0.car.name) }
  }
}

/// Which car a widget shows; without a choice, the one the app showed last.
struct ChooseCar: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Choose a car"
  static let description = IntentDescription("The car this widget shows.")
  @Parameter(title: "Car") var car: CarChoice?
}
