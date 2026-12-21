import SwiftUI
import UniformTypeIdentifiers

extension UTType {
  /// Declared in Info.plist: it is what makes AirDrop and Files offer a pack to this app.
  static let carPack = UTType(exportedAs: "com.ajmcastro.mazdadash.cx5pack")
}

/// The first screen, while there is no car on the device.
struct WelcomeView: View {
  @Environment(AppModel.self) private var model
  @State private var choosing = false

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 24) {
        VStack(alignment: .leading, spacing: 8) {
          Text("Your car's data, on this device").font(.largeTitle.bold())
          Text("Everything stays here: the app never sends your data anywhere.").foregroundStyle(Color.subtle)
        }
        .padding(.top, 40)
        VStack(alignment: .leading, spacing: 16) {
          step(1, "On your Mac, in the project folder, run `make mobile-pack`.")
          step(2, "AirDrop the file it makes, for example `db/cx5.cx5pack`, to this device.")
          step(3, "Choose Mazda Data when iOS asks. Each car has its own file.")
        }
        .cardStyle()
        Text("A pack holds your car's VIN: keep it private.").font(.footnote).foregroundStyle(Color.subtle)
        VStack(spacing: 12) {
          Button { choosing = true } label: {
            Label("Choose a file", systemImage: "folder").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glassProminent)
          Button { Task { await model.loadDemo() } } label: {
            Text("Try it with demo data").frame(maxWidth: .infinity)
          }
          .buttonStyle(.glass)
        }
        .controlSize(.large)
      }
      .frame(maxWidth: 560)
      .padding(24)
      .frame(maxWidth: .infinity)
    }
    .background(Color.ground)
    .packImporter(isPresented: $choosing)
  }

  private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(number, format: .number).font(.figure(.title2)).foregroundStyle(Color.soul)
      Text(text)
    }
    .accessibilityElement(children: .combine)
  }
}

extension View {
  /// The system's file picker for data packs.
  func packImporter(isPresented: Binding<Bool>) -> some View { modifier(PackImporter(isPresented: isPresented)) }
}

private struct PackImporter: ViewModifier {
  @Environment(AppModel.self) private var model
  @Binding var isPresented: Bool
  func body(content: Content) -> some View {
    content.fileImporter(isPresented: $isPresented, allowedContentTypes: [.carPack]) { result in
      switch result {
      case .success(let url): Task { await model.importPack(at: url) }
      case .failure(let error): model.problem = error.localizedDescription
      }
    }
  }
}
