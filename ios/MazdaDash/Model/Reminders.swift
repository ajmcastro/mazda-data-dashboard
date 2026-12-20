import Foundation
import UserNotifications

/// Reminders scheduled on this device from the forecasts (M90): no server, nothing sent. Off until the owner turns them on.
struct Reminder: Decodable, Sendable {
  let id, day, title, body: String
}

enum Reminders {
  /// They all start with this, so the app's own can be told apart and replaced.
  static let prefix = "car-"

  /// Asks iOS for permission, the first time.
  static func allow() async -> Bool {
    (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
  }

  /// Replaces the scheduled reminders with these: each at nine in the morning of its day, the past ones left out.
  static func schedule(_ reminders: [Reminder], now: Date = .now) async {
    let center = UNUserNotificationCenter.current()
    let old = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
    center.removePendingNotificationRequests(withIdentifiers: old)
    for reminder in reminders {
      let parts = reminder.day.split(separator: "-").compactMap { Int($0) }
      guard parts.count == 3 else { continue }
      let when = DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 9)
      guard let date = Calendar.current.date(from: when), date > now else { continue }
      let content = UNMutableNotificationContent()
      content.title = reminder.title
      content.body = reminder.body
      content.sound = .default
      let trigger = UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
      try? await center.add(UNNotificationRequest(identifier: prefix + reminder.id, content: content, trigger: trigger))
    }
  }

  static func clear() async {
    let center = UNUserNotificationCenter.current()
    let ours = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
    center.removePendingNotificationRequests(withIdentifiers: ours)
  }
}
