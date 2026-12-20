import SwiftUI

/// The car's side view, in its own shape: the outline the 3D view of the web app is made from.
struct CarSilhouette: View {
  let profile: CarProfile
  /// metres the width of the view stands for, to draw several cars at one scale (nil: this car fills it)
  var span: Double?

  var body: some View {
    let length = span ?? profile.length
    Canvas { context, size in
      let scale = size.width / length
      let place = CGAffineTransform(translationX: (length - profile.length) / 2 * scale, y: 0).scaledBy(x: scale, y: scale)
      let body = Path(outline: profile.lower).applying(place)
      let cabin = Path(outline: profile.cabin).applying(place)
      let ground = profile.height * scale

      // the car's shadow, then the car in a neutral metallic: red and amber are kept for what needs attention
      let floor = CGRect(x: 0, y: ground - 5, width: size.width, height: 12).insetBy(dx: size.width * 0.05, dy: 0)
      context.drawLayer { layer in
        layer.addFilter(.blur(radius: 7))
        layer.fill(Path(ellipseIn: floor), with: .color(Color(light: 0x8B857A, dark: 0x3A4048)))
      }
      func shade(_ colors: [Color], from top: Double, to bottom: Double) -> GraphicsContext.Shading {
        .linearGradient(
          Gradient(colors: colors), startPoint: CGPoint(x: 0, y: ground * top), endPoint: CGPoint(x: 0, y: ground * bottom))
      }
      let glass = [Color(light: 0x5B636C, dark: 0x4B535C), Color(light: 0x2B3036, dark: 0x22262B)]
      context.fill(cabin, with: shade(glass, from: 0, to: 0.5))
      context.stroke(cabin, with: .color(Color(light: 0x8D949B, dark: 0x9AA1A9)), lineWidth: 2)
      let metal = [
        Color(light: 0xC3C8CD, dark: 0xB4BAC1), Color(light: 0x8F969D, dark: 0x7C838B), Color(light: 0x5F666D, dark: 0x454B52),
      ]
      context.fill(body, with: shade(metal, from: 0.28, to: 0.95))
      context.drawLayer { layer in
        // a line of light along the shoulder
        layer.clip(to: body)
        layer.addFilter(.blur(radius: 3))
        let shoulder = CGRect(x: 0, y: ground * 0.4, width: size.width, height: ground * 0.035)
        layer.fill(Path(shoulder), with: .color(.white.opacity(0.35)))
      }
      let rim = Color(light: 0xD5D9DD, dark: 0xC3C8CE)
      for wheel in profile.wheels {
        let centre = CGPoint(x: wheel.cx, y: wheel.cy).applying(place)
        func disc(_ part: Double) -> Path {
          let r = wheel.r * part * scale
          return Path(ellipseIn: CGRect(x: centre.x - r, y: centre.y - r, width: 2 * r, height: 2 * r))
        }
        context.fill(disc(1), with: .color(Color(light: 0x1C1E21, dark: 0x24272B)))
        context.fill(disc(0.68), with: .color(rim))
        context.fill(disc(0.6), with: .color(Color(light: 0x3A3F45, dark: 0x0F1113)))
        for spoke in 0..<10 {
          let angle = Double(spoke) / 10 * 2 * .pi - .pi / 2
          let reach = wheel.r * 0.63 * scale
          var line = Path()
          line.move(to: centre)
          line.addLine(to: CGPoint(x: centre.x + cos(angle) * reach, y: centre.y + sin(angle) * reach))
          context.stroke(line, with: .color(rim), lineWidth: max(1, 0.028 * scale))
        }
        context.fill(disc(0.12), with: .color(rim))
      }
    }
    .aspectRatio(length / (profile.height + 0.06), contentMode: .fit)
    .accessibilityHidden(true)
  }
}

extension Path {
  /// Reads the outlines `profile.ts` writes: `M x y L x y … Z`.
  init(outline: String) {
    self.init()
    var numbers: [Double] = []
    for token in outline.split(separator: " ") {
      if let value = Double(token) { numbers.append(value) }
    }
    let corners = stride(from: 0, to: numbers.count - 1, by: 2).map { CGPoint(x: numbers[$0], y: numbers[$0 + 1]) }
    guard corners.count > 2 else { return }
    // the outline is a few straight lines: each corner is rounded, up to 12 cm or half of the shorter side
    func toward(_ from: CGPoint, _ to: CGPoint, _ distance: Double) -> CGPoint {
      let length = hypot(to.x - from.x, to.y - from.y)
      let part = length > 0 ? min(0.5, distance / length) : 0
      return CGPoint(x: from.x + (to.x - from.x) * part, y: from.y + (to.y - from.y) * part)
    }
    for (i, corner) in corners.enumerated() {
      let before = corners[(i + corners.count - 1) % corners.count], after = corners[(i + 1) % corners.count]
      let reach = min(0.12, hypot(before.x - corner.x, before.y - corner.y) / 2, hypot(after.x - corner.x, after.y - corner.y) / 2)
      let start = toward(corner, before, reach)
      if i == 0 { move(to: start) } else { addLine(to: start) }
      addQuadCurve(to: toward(corner, after, reach), control: corner)
    }
    closeSubpath()
  }
}
