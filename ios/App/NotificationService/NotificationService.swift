import UIKit
import UserNotifications

/// iOS owns the app mark. Show the sender as an attachment using only bundled
/// artwork, so an offline device never needs another request to show an alert.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler deliver: @escaping (UNNotificationContent) -> Void
    ) {
        guard let key = request.content.userInfo["icon"] as? String,
              let image = Self.artwork(key), let png = image.pngData(),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            deliver(request.content)
            return
        }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).png")
        do {
            try png.write(to: file)
            let attachment = try UNNotificationAttachment(identifier: "sender", url: file)
            content.attachments.insert(attachment, at: 0)
            deliver(content)
        } catch {
            try? FileManager.default.removeItem(at: file)
            deliver(request.content)
        }
    }

    private static func artwork(_ key: String) -> UIImage? {
        if key.hasPrefix("ic_bot_"), let index = Int(key.dropFirst("ic_bot_".count)),
           let sheet = UIImage(named: "tray-avatars")?.cgImage {
            // Rows are Bot designs and the eight columns are their eye styles.
            let size = sheet.width / 8
            guard size > 0, index >= 0, index < sheet.height / size * 8 else { return nil }
            let tile = CGRect(x: index % 8 * size, y: index / 8 * size, width: size, height: size)
            return sheet.cropping(to: tile).map { UIImage(cgImage: $0) }
        }
        guard key.hasPrefix("ic_provider_") else { return nil }
        let name = String(key.dropFirst("ic_provider_".count))
        guard name.range(of: "^[a-z0-9]{1,24}$", options: .regularExpression) != nil,
              let logo = UIImage(named: name, in: nil, compatibleWith: UITraitCollection(userInterfaceStyle: .light)) else { return nil }
        // The light artwork on a white tile reads on both lock screen themes.
        return UIGraphicsImageRenderer(size: CGSize(width: 40, height: 40)).image { context in
            UIColor.white.setFill()
            context.fill(context.format.bounds)
            (logo.renderingMode == .alwaysTemplate ? logo.withTintColor(.black, renderingMode: .alwaysOriginal) : logo)
                .draw(in: CGRect(x: 4, y: 4, width: 32, height: 32))
        }
    }
}
