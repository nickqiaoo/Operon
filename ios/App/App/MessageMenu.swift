import UIKit

/// The system context menu on a message: hold it, and it lifts off a dimmed
/// page with its actions beside it.
///
/// The page draws the messages, so UIKit cannot know where one is. The page
/// therefore arms the message a finger has just landed on, and takes it back
/// when the finger lifts or moves on. By the time a hold is long enough for
/// UIKit to ask for a menu, the answer is already here.
final class MessageMenuController: NSObject, UIContextMenuInteractionDelegate {
    struct Item {
        let id: String
        let title: String
        let symbol: String?
    }

    /// One message under a finger. Answers once: the picked item, or nil.
    final class Target {
        let rect: CGRect
        let radius: CGFloat
        let items: [Item]
        fileprivate var preview: UITargetedPreview?
        private var answer: ((String?) -> Void)?

        init(rect: CGRect, radius: CGFloat, items: [Item], answer: @escaping (String?) -> Void) {
            self.rect = rect
            self.radius = radius
            self.items = items
            self.answer = answer
        }

        fileprivate func finish(_ id: String?) {
            answer?(id)
            answer = nil
        }
    }

    private weak var page: UIView?
    private var armed: Target?
    /// The one UIKit has asked about. It outlives `armed`: an opening menu
    /// cancels the page's touch, and the page then disarms.
    private var asked: Target?
    private var isOpen = false

    /// Before the first touch: a gesture added under a finger misses that finger.
    func attach(to page: UIView) {
        guard self.page !== page else { return }
        self.page = page
        page.addInteraction(UIContextMenuInteraction(delegate: self))
    }

    func arm(_ target: Target) {
        disarm()
        // Let go between UIKit asking and the menu opening: nothing else says so.
        if !isOpen {
            asked?.finish(nil)
            asked = nil
        }
        armed = target
    }

    func disarm() {
        if armed !== asked { armed?.finish(nil) }
        armed = nil
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard let target = armed, target.rect.contains(location) else { return nil }
        target.preview = makePreview(target)
        asked = target
        let configuration = UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
            UIMenu(children: target.items.map { item in
                UIAction(title: item.title, image: item.symbol.flatMap { UIImage(systemName: $0) }) { _ in
                    target.finish(item.id)
                }
            })
        }
        // Copy stays on top when the menu opens above the message too.
        configuration.preferredMenuElementOrder = .fixed
        return configuration
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier identifier: NSCopying) -> UITargetedPreview? {
        asked?.preview
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, dismissalPreviewForItemWithIdentifier identifier: NSCopying) -> UITargetedPreview? {
        asked?.preview
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration, animator: UIContextMenuInteractionAnimating?) {
        isOpen = true
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration, animator: UIContextMenuInteractionAnimating?) {
        isOpen = false
        let target = asked
        let end = { [weak self] in
            target?.finish(nil)
            if self?.asked === target { self?.asked = nil }
        }
        if let animator { animator.addCompletion(end) } else { end() }
    }

    /// A picture of the message alone: the web view is one view to UIKit, and
    /// lifting that would lift the whole page.
    private func makePreview(_ target: Target) -> UITargetedPreview? {
        guard let page, page.window != nil else { return nil }
        // Under the bars the page is faded out, and would lift off as a blank strip.
        let clear = page.bounds.inset(by: UIEdgeInsets(top: page.safeAreaInsets.top, left: 0, bottom: 0, right: 0))
        let visible = target.rect.intersection(clear)
        guard !visible.isEmpty,
              let picture = page.resizableSnapshotView(from: visible, afterScreenUpdates: false, withCapInsets: .zero)
        else { return nil }
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = .clear
        parameters.visiblePath = UIBezierPath(roundedRect: picture.bounds, cornerRadius: target.radius)
        return UITargetedPreview(view: picture, parameters: parameters,
                                 target: UIPreviewTarget(container: page, center: CGPoint(x: visible.midX, y: visible.midY)))
    }
}
