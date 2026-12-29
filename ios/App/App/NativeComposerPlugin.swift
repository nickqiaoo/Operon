import UIKit
import Capacitor
import UniformTypeIdentifiers
import PhotosUI

// Shared by the input, send/stop button and the effort track (#4BA5F9).
private let composerBlue = UIColor(red: 75 / 255, green: 165 / 255, blue: 249 / 255, alpha: 1)

/// A single native editor shared by the visible conversation. The DOM reserves
/// its height; only UIKit moves the editor during the keyboard animation.
@objc(NativeComposerPlugin)
public final class NativeComposerPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate, PHPickerViewControllerDelegate {
    public let identifier = "NativeComposerPlugin"
    public let jsName = "NativeComposer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "layout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "hide", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reset", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setScrollButton", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSelectionAsk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "focus", returnType: CAPPluginReturnPromise),
    ]
    private var editor: NativeComposerView?
    private var pickingOwner: String?
    private var scrollButton: UIView?
    private var scrollOwner = ""

    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(askSelection), name: ShellWebView.askSelection, object: nil)
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    @objc private func askSelection() {
        notifyListeners("askSelection", data: [:])
    }

    /// Whether the text-selection menu offers Ask; see `ShellWebView.buildMenu`.
    @objc func setSelectionAsk(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            ShellWebView.selectionAskEnabled = call.getBool("enabled") ?? false
            call.resolve()
        }
    }

    /// After an Ask: start the question right away, keyboard up.
    @objc func focus(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.editor?.focusEditor()
            call.resolve()
        }
    }

    @objc func setScrollButton(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let id = call.getString("id") else { call.resolve(); return }
            guard call.getBool("visible") == true else {
                if self.scrollOwner == id { self.scrollButton?.removeFromSuperview() }
                call.resolve()
                return
            }
            guard let root = self.bridge?.viewController?.parent as? ShellRootController else {
                call.reject("Native shell is unavailable")
                return
            }
            let size = CGFloat(call.getDouble("size") ?? 36)
            if self.scrollButton == nil {
                let material: UIVisualEffect
                if #available(iOS 26.0, *) {
                    let glass = UIGlassEffect(style: .regular)
                    glass.isInteractive = true
                    material = glass
                } else { material = UIBlurEffect(style: .systemMaterial) }
                let glass = UIVisualEffectView(effect: material)
                let button = UIButton(type: .system)
                button.setImage(UIImage(systemName: "arrow.down", withConfiguration: UIImage.SymbolConfiguration(pointSize: 16, weight: .medium)), for: .normal)
                button.tintColor = .label
                button.accessibilityLabel = "Scroll to bottom"
                button.addAction(UIAction { [weak self] _ in
                    guard let self else { return }
                    self.notifyListeners("scrollToBottom", data: ["id": self.scrollOwner])
                }, for: .touchUpInside)
                glass.contentView.addSubview(button)
                // The blur under the glass is what `frost` is to the field.
                let view = UIView()
                for layer in [UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial)), glass] {
                    layer.clipsToBounds = true
                    view.addSubview(layer)
                }
                self.scrollButton = view
            }
            guard let view = self.scrollButton else { call.resolve(); return }
            self.scrollOwner = id
            view.frame = CGRect(x: CGFloat(call.getDouble("x") ?? 0), y: CGFloat(call.getDouble("y") ?? 0), width: size, height: size)
            for case let layer as UIVisualEffectView in view.subviews {
                layer.frame = view.bounds
                layer.layer.cornerRadius = size / 2
                layer.contentView.subviews.first?.frame = view.bounds
            }
            if view.superview == nil { root.view.insertSubview(view, aboveSubview: root.bridgeController.view) }
            call.resolve()
        }
    }

    @objc func update(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let root = self.bridge?.viewController?.parent as? ShellRootController else {
                call.reject("Native shell is unavailable")
                return
            }
            let editor = self.editor ?? NativeComposerView()
            self.editor = editor
            editor.onEvent = { [weak self] name, data in self?.notifyListeners(name, data: data) }
            editor.onPickFiles = { [weak self] photos in self?.pickFiles(photos: photos) }
            editor.onImageItem = { [weak self] provider, owner in self?.loadImage(provider, owner: owner) }
            if editor.superview == nil {
                root.view.insertSubview(editor, aboveSubview: root.bridgeController.view)
            }
            editor.configure(call.jsObjectRepresentation)
            call.resolve()
        }
    }

    @objc func layout(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            // `applied: false` tells the page its anchor was dropped (another owner
            // configured the editor since), so it can claim it again instead of
            // deduping every later measure against an anchor UIKit never used.
            guard let editor = self?.editor, editor.owner == call.getString("id") else { call.resolve(["applied": false]); return }
            editor.setAnchor(
                x: CGFloat(call.getDouble("x") ?? 12), width: CGFloat(call.getDouble("width") ?? 0),
                bottom: CGFloat(call.getDouble("bottom") ?? 8), keyboardOpen: call.getBool("keyboardOpen") ?? false
            )
            call.resolve(["applied": true])
        }
    }

    @objc func hide(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            if let editor = self?.editor, editor.owner == call.getString("id") {
                editor.endEditing(true)
                editor.flushChange()
                editor.removeFromSuperview()
                // An `update` puts it back in the tree: wait there for a fresh anchor
                // rather than reappear wherever this owner last was.
                editor.isHidden = true
            }
            call.resolve()
        }
    }

    /// The page calls this once on load. Capacitor reloads the WebView in place
    /// when iOS kills its content process (common after a while in the
    /// background), and these views live outside it: without a reset the
    /// previous page's composer stays on screen over whatever the new page
    /// shows, still owned by an id nothing answers to.
    @objc func reset(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { call.resolve(); return }
            if let editor = self.editor {
                editor.onEvent = nil
                editor.endEditing(true)
                editor.removeFromSuperview()
            }
            self.editor = nil
            self.pickingOwner = nil
            self.scrollButton?.removeFromSuperview()
            self.scrollOwner = ""
            ShellWebView.selectionAskEnabled = false
            call.resolve()
        }
    }

    private func pickFiles(photos: Bool) {
        guard let presenter = bridge?.viewController?.parent, let editor else { return }
        pickingOwner = editor.owner
        editor.endEditing(true)
        if photos {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 10
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            presenter.present(picker, animated: true)
        } else {
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
            picker.allowsMultipleSelection = true
            picker.delegate = self
            presenter.present(picker, animated: true)
        }
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let owner = pickingOwner else { return }
        pickingOwner = nil
        // File reads/base64 encoding never run on the editing thread.
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var files: [JSObject] = []
            var oversized = false
            for url in urls {
                let access = url.startAccessingSecurityScopedResource()
                defer { if access { url.stopAccessingSecurityScopedResource() } }
                guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 10 * 1024 * 1024 else {
                    oversized = true
                    continue
                }
                guard let data = try? Data(contentsOf: url) else { continue }
                let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
                files.append(["name": url.lastPathComponent, "type": type, "url": "data:\(type);base64,\(data.base64EncodedString())"])
            }
            let result = files
            let showSizeWarning = oversized
            DispatchQueue.main.async {
                self?.notifyListeners("files", data: ["id": owner, "files": result])
                if showSizeWarning { self?.showFileWarning() }
            }
        }
    }

    public func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let owner = pickingOwner else { return }
        pickingOwner = nil
        for result in results {
            loadImage(result.itemProvider, owner: owner)
        }
    }

    private func loadImage(_ provider: NSItemProvider, owner: String) {
        guard let identifier = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true }) else { return }
        provider.loadFileRepresentation(forTypeIdentifier: identifier) { [weak self] url, _ in
            guard let url, let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return }
            guard size <= 10 * 1024 * 1024 else {
                DispatchQueue.main.async { self?.showFileWarning() }
                return
            }
            guard let data = try? Data(contentsOf: url) else { return }
            let type = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
                ?? UTType(identifier)?.preferredMIMEType ?? "image/jpeg"
            let file: JSObject = ["name": url.lastPathComponent, "type": type, "url": "data:\(type);base64,\(data.base64EncodedString())"]
            DispatchQueue.main.async { self?.notifyListeners("files", data: ["id": owner, "files": [file]]) }
        }
    }

    private func showFileWarning() {
        let alert = UIAlertController(title: "File too large", message: "Choose files smaller than 10 MB.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        bridge?.viewController?.parent?.present(alert, animated: true)
    }
}

private final class ComposerTokenContainer: UIView {
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        subviews.contains { !$0.isHidden && $0.frame.contains(point) }
    }
}

/// A single line in both places: artwork, name, then a hint or a remove mark.
private final class ComposerItemButton: UIButton {
    private let artwork = UIImageView()
    private let nameLabel = UILabel()
    private let hintLabel = UILabel()
    private let removeMark = UIImageView()
    private let inline: Bool
    let iconKey: String

    init(title: String, icon: String, hint: String? = nil, inline: Bool) {
        self.inline = inline
        iconKey = icon
        super.init(frame: .zero)
        let ink = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 125/255, green: 211/255, blue: 252/255, alpha: 1)
                : UIColor(red: 3/255, green: 105/255, blue: 161/255, alpha: 1)
        }
        artwork.contentMode = .scaleAspectFit
        artwork.tintColor = inline ? ink : .secondaryLabel
        artwork.layer.cornerRadius = icon.hasPrefix("app:") ? 4 : 0
        artwork.clipsToBounds = true
        nameLabel.text = title
        nameLabel.textColor = inline ? ink : .label
        nameLabel.font = UIFontMetrics(forTextStyle: .callout).scaledFont(for: .systemFont(ofSize: 16, weight: .medium))
        nameLabel.adjustsFontForContentSizeCategory = true
        if inline {
            removeMark.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .medium))
            removeMark.tintColor = ink.withAlphaComponent(0.6)
            addSubview(removeMark)
        } else {
            hintLabel.text = hint
            hintLabel.textColor = .secondaryLabel
            hintLabel.font = .preferredFont(forTextStyle: .footnote)
            hintLabel.textAlignment = .right
            addSubview(hintLabel)
        }
        addSubview(artwork)
        addSubview(nameLabel)
        accessibilityLabel = inline ? "Remove \(title)" : title
        accessibilityValue = hint
        layer.cornerRadius = inline ? 6 : 12
    }

    required init?(coder: NSCoder) { fatalError() }

    func setArtwork(_ image: UIImage?) {
        let template = !iconKey.contains(":")
        artwork.image = template ? image?.withRenderingMode(.alwaysTemplate) : image
    }

    override var isHighlighted: Bool {
        didSet { backgroundColor = isHighlighted ? .tertiarySystemFill : .clear }
    }

    override func sizeThatFits(_ size: CGSize) -> CGSize {
        let width = min(ceil(nameLabel.intrinsicContentSize.width), 248) + 44
        return CGSize(width: min(width, size.width), height: size.height)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let iconSize: CGFloat = inline ? 18 : 20
        artwork.frame = CGRect(x: inline ? 2 : 12, y: bounds.midY - iconSize / 2, width: iconSize, height: iconSize)
        let start = artwork.frame.maxX + (inline ? 4 : 10)
        let end = bounds.width - (inline ? 20 : 12)
        let width = max(0, end - start)
        let titleWidth = min(width, ceil(nameLabel.intrinsicContentSize.width))
        nameLabel.frame = CGRect(x: start, y: 0, width: titleWidth, height: bounds.height)
        if inline {
            removeMark.frame = CGRect(x: end + 5, y: bounds.midY - 5, width: 10, height: 10)
        } else {
            let available = width - titleWidth - 12
            hintLabel.isHidden = available < 40
            hintLabel.frame = CGRect(x: end - max(0, available), y: 0, width: max(0, available), height: bounds.height)
        }
    }
}

final class NativeComposerView: UIView, UITextViewDelegate, UITextPasteDelegate {
    private(set) var owner = ""
    private var revision = 0
    private let glass: UIVisualEffectView
    /// The transcript runs under the field to the bottom of the screen, and a line of it
    /// right behind "Ask anything…" read as one with it. Blurred here in the field's own
    /// shape, so that around it the page stays clear (as ShellChromeController's `frosted`).
    private let frost = UIVisualEffectView(effect: nil)
    let textView = UITextView()
    private let placeholder = UILabel()
    private let attach = UIButton(type: .system)
    private let send = UIButton(type: .system)
    private let options = UIButton(type: .custom)
    private let contextRing = UIButton(type: .custom)
    private let contextPopover = ContextPopover(frame: .zero)
    private let dismissAction = UIButton(type: .system)
    private var activeActionID: String?
    private let mode = UIButton(type: .system)
    private let picker = ComposerModelPicker(frame: .zero)
    private let tokens = UIScrollView()
    private let inlineTokens = ComposerTokenContainer()
    private let suggestionPanel = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
    private let suggestions = UIScrollView()
    private var state: JSObject = [:]
    private var tokenItems: [(id: String, title: String, thumbnail: String?)] = []
    private var hasThumbnails: Bool { tokenItems.contains { $0.thumbnail != nil } }
    private static let thumbnailSize: CGFloat = 80
    /// Matches the DOM spacer's height transition (NativeChatComposer.tsx).
    private static let growDuration: TimeInterval = 0.2
    private var inlineTokenItems: [(id: String, title: String, icon: String)] = []
    private var icons: [String: UIImage] = [:]
    private var suggestionItems: [JSObject] = []
    private var draftSync: DispatchWorkItem?
    private var anchorX: CGFloat = 12
    private var anchorWidth: CGFloat = 0
    private var closedBottom: CGFloat = 8
    private var keyboardTop: CGFloat?
    private var lastHeight: CGFloat = 0
    private var applyingText = false
    /// Text a send already cleared here; the page may still echo it for a moment.
    private var sentText: String?
    private var submissionPending = false
    var onEvent: ((String, JSObject) -> Void)?
    var onPickFiles: ((Bool) -> Void)?
    var onImageItem: ((NSItemProvider, String) -> Void)?
    private lazy var defaultPasteConfiguration = textView.pasteConfiguration
    private lazy var imagePasteConfiguration = UIPasteConfiguration(acceptableTypeIdentifiers:
        (defaultPasteConfiguration?.acceptableTypeIdentifiers ?? [UTType.text.identifier, UTType.url.identifier])
            + [UTType.image.identifier])

    override init(frame: CGRect) {
        if #available(iOS 26.0, *) {
            glass = UIVisualEffectView(effect: nil)
        } else {
            glass = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
        }
        super.init(frame: frame)
        isHidden = true
        accessibilityIdentifier = "native-chat-composer"
        glass.layer.cornerRadius = 28
        glass.layer.cornerCurve = .continuous
        glass.clipsToBounds = true
        frost.layer.cornerCurve = .continuous
        frost.clipsToBounds = true
        addSubview(frost)
        addSubview(glass)
        for child in [tokens, attach, textView, placeholder, send, options, contextRing, dismissAction, mode] {
            glass.contentView.addSubview(child)
        }
        suggestionPanel.layer.cornerRadius = 18
        suggestionPanel.layer.cornerCurve = .continuous
        suggestionPanel.clipsToBounds = true
        suggestionPanel.layer.borderWidth = 0.5
        suggestionPanel.layer.borderColor = UIColor.separator.withAlphaComponent(0.25).cgColor
        suggestionPanel.accessibilityIdentifier = "native-composer-suggestions"
        suggestionPanel.contentView.addSubview(suggestions)
        addSubview(suggestionPanel)
        textView.backgroundColor = .clear
        textView.font = .preferredFont(forTextStyle: .body)
        let paragraph = NSMutableParagraphStyle()
        // Extra space belongs between lines. A minimum line height pushes the
        // first baseline down compared with the caret of an empty field.
        paragraph.lineSpacing = 6
        textView.typingAttributes = [
            .font: UIFont.preferredFont(forTextStyle: .body),
            .foregroundColor: UIColor.label,
            .paragraphStyle: paragraph,
        ]
        textView.adjustsFontForContentSizeCategory = true
        textView.textColor = .label
        textView.tintColor = composerBlue
        textView.textContainerInset = UIEdgeInsets(top: 10, left: 0, bottom: 10, right: 0)
        textView.textContainer.lineFragmentPadding = 0
        textView.keyboardDismissMode = .interactive
        textView.accessibilityLabel = "Message"
        textView.accessibilityIdentifier = "native-message-input"
        textView.delegate = self
        textView.pasteDelegate = self
        textView.addSubview(inlineTokens)
        placeholder.font = textView.font
        placeholder.textColor = .placeholderText
        placeholder.isUserInteractionEnabled = false
        placeholder.isAccessibilityElement = false
        suggestions.showsVerticalScrollIndicator = true
        suggestions.keyboardDismissMode = .none
        tokens.showsHorizontalScrollIndicator = false
        attach.setImage(UIImage(systemName: "plus", withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .medium)), for: .normal)
        attach.tintColor = .label
        attach.accessibilityLabel = "Attachments"
        attach.showsMenuAsPrimaryAction = true
        options.tintColor = .label
        options.contentHorizontalAlignment = .left
        options.titleLabel?.adjustsFontSizeToFitWidth = true
        options.titleLabel?.minimumScaleFactor = 0.8
        options.titleLabel?.lineBreakMode = .byTruncatingTail
        options.accessibilityLabel = "Model and options"
        options.addTarget(self, action: #selector(showModelPicker), for: .touchUpInside)
        contextRing.tintColor = .label
        contextRing.accessibilityLabel = "Context window"
        contextRing.accessibilityIdentifier = "native-context-usage"
        contextRing.addTarget(self, action: #selector(showContext), for: .touchUpInside)
        addSubview(contextPopover)
        dismissAction.accessibilityIdentifier = "native-dismiss-composer-action"
        dismissAction.addTarget(self, action: #selector(dismissActionTapped), for: .touchUpInside)
        mode.accessibilityLabel = "Mode"
        mode.showsMenuAsPrimaryAction = true
        picker.onAction = { [weak self] in self?.emitAction($0) }
        addSubview(picker)
        send.addTarget(self, action: #selector(sendTapped), for: .touchUpInside)
        send.accessibilityIdentifier = "native-send-message"
        NotificationCenter.default.addObserver(self, selector: #selector(keyboardChanged), name: UIResponder.keyboardWillChangeFrameNotification, object: nil)
    }

    convenience init() { self.init(frame: .zero) }
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }
    deinit { draftSync?.cancel(); NotificationCenter.default.removeObserver(self) }

    override func didMoveToSuperview() {
        super.didMoveToSuperview()
        if superview == nil { contextPopover.isHidden = true }
    }

    func configure(_ next: JSObject) {
        let nextOwner = next["id"] as? String ?? ""
        let changedOwner = owner != nextOwner
        if changedOwner {
            endEditing(true)
            flushChange()
            draftSync?.cancel()
            owner = nextOwner
            revision = next["revision"] as? Int ?? 0
            lastHeight = 0
            sentText = nil
            submissionPending = false
            closedBottom = superview?.safeAreaInsets.bottom ?? 8
            isHidden = true // Wait for this owner's DOM anchor, rather than flash at the previous chat's position.
        }
        let previous = state
        state = next
        let incoming = next["text"] as? String ?? ""
        let echoesSentText = incoming == sentText
        if !echoesSentText { sentText = nil }
        // Ignore echoes overtaken by local typing; never replace marked IME text.
        if !echoesSentText, (changedOwner || next["revision"] as? Int == revision), textView.markedTextRange == nil, incoming != textView.text {
            applyingText = true
            let oldLength = (textView.text as NSString).length
            let selection = textView.selectedRange
            textView.text = incoming
            let newLength = (incoming as NSString).length
            textView.selectedRange = NSRange(location: min(newLength, max(0, selection.location + newLength - oldLength)), length: 0)
            applyingText = false
        }
        if (next["submitting"] as? Bool) == true { submissionPending = true }
        else { submissionPending = false }
        placeholder.text = next["placeholder"] as? String ?? "Message…"
        tokenItems = (next["attachments"] as? [JSObject] ?? []).compactMap { item in
            guard let id = item["id"] as? String, let title = item["title"] as? String else { return nil }
            return ("attachment:\(id)", title, item["thumbnail"] as? String)
        }
        inlineTokenItems = ["quote", "mention", "skill"].flatMap { kind in
            (next[kind + "s"] as? [JSObject] ?? []).compactMap { item -> (String, String, String)? in
                guard let id = item["id"] as? String, let title = item["title"] as? String else { return nil }
                return ("\(kind):\(id)", title, item["icon"] as? String ?? kind)
            }
        }
        suggestionItems = next["suggestions"] as? [JSObject] ?? []
        // Rebuilding a token/list while a finger is down would interrupt its tap.
        func changed(_ key: String) -> Bool {
            changedOwner || !NSArray(array: previous[key] as? [JSObject] ?? []).isEqual(to: next[key] as? [JSObject] ?? [])
        }
        if ["attachments", "quotes", "mentions", "skills"].contains(where: changed) { rebuildTokens() }
        if changed("suggestions") { rebuildSuggestions() }
        let images = next["icons"] as? [String: String] ?? [:]
        if changedOwner || images != (previous["icons"] as? [String: String] ?? [:]) {
            icons = images.compactMapValues(Self.decodeImage)
            for case let button as ComposerItemButton in inlineTokens.subviews + suggestions.subviews {
                button.setArtwork(icons[button.iconKey])
            }
        }
        let menuItems = next["menu"] as? [JSObject] ?? []
        if changedOwner || previous["modelTitle"] as? String != next["modelTitle"] as? String ||
            !NSArray(array: previous["menu"] as? [JSObject] ?? []).isEqual(to: menuItems) {
            if changedOwner { picker.isHidden = true }
            configureTools(menuItems)
        }
        let context = next["contextWindow"] as? JSObject
        if changedOwner || !NSDictionary(dictionary: previous["contextWindow"] as? JSObject ?? [:]).isEqual(to: context ?? [:]) {
            if changedOwner { contextPopover.isHidden = true }
            let fraction = (context?["fraction"] as? NSNumber)?.doubleValue
            contextRing.setImage(Self.ring(fraction), for: .normal)
            contextRing.accessibilityValue = context?["percent"] as? String
            if let context, let fraction { contextPopover.configure(context, fraction: fraction) }
        }
        var attachmentActions: [UIMenuElement] = []
        let allowsAttachments = next["allowAttachments"] as? Bool == true
        textView.pasteConfiguration = allowsAttachments ? imagePasteConfiguration : defaultPasteConfiguration
        if allowsAttachments {
            attachmentActions = [
                UIAction(title: "Photo Library", image: UIImage(systemName: "photo.on.rectangle")) { [weak self] _ in self?.onPickFiles?(true) },
                UIAction(title: "Choose Files", image: UIImage(systemName: "folder")) { [weak self] _ in self?.onPickFiles?(false) },
            ]
        }
        let actions = menuItems.filter(Self.isComposerAction)
        if !actions.isEmpty {
            attachmentActions.append(UIMenu(options: .displayInline, children: menuElements(actions)))
        }
        let activeAction = actions.first { $0["selected"] as? Bool == true }
        attach.accessibilityLabel = actions.isEmpty ? "Attachments" : "Add"
        attach.accessibilityValue = activeAction?["title"] as? String
        attach.menu = UIMenu(children: attachmentActions)
        attach.isHidden = attachmentActions.isEmpty
        refresh()
    }

    func setAnchor(x: CGFloat, width: CGFloat, bottom: CGFloat, keyboardOpen: Bool) {
        guard width > 0 else { return }
        anchorX = x
        anchorWidth = width
        if !keyboardOpen { closedBottom = max(0, bottom) }
        isHidden = false
        refresh()
        if #available(iOS 26.0, *), glass.effect == nil {
            // Install the material after it has a frame and a rendered WebView backdrop.
            UIView.animate(withDuration: 0.2) {
                self.frost.effect = UIBlurEffect(style: .systemUltraThinMaterial)
                self.glass.effect = UIGlassEffect(style: .regular)
            }
        }
    }

    private var running: Bool { state["running"] as? Bool ?? false }
    private var hasDraft: Bool { !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !tokenItems.isEmpty || !inlineTokenItems.isEmpty || state["hasContext"] as? Bool == true }
    private var primaryAction: String {
        guard running else { return "send" }
        let hasMention = inlineTokenItems.contains { !$0.id.hasPrefix("quote:") }
        return textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && tokenItems.isEmpty && !hasMention ? "stop" : "steer"
    }
    /// Focused, holding a draft or showing an active action: the text gets its own row and the
    /// controls move to a row beneath it. Otherwise one compact row.
    private var expanded: Bool { textView.isFirstResponder || hasDraft || activeActionID != nil }

    private func refresh() {
        guard let parent = superview, anchorWidth > 0 else { return }
        let isExpanded = expanded
        let leading: CGFloat = isExpanded || attach.isHidden ? 16 : 52
        // Collapsed and idle there is nothing to send (no draft, no focus), so
        // the greyed send button is dropped; it stays only as the stop button.
        let showsSend = isExpanded || running
        let trailing: CGFloat = isExpanded || !showsSend ? 16 : 50
        let textWidth = max(40, anchorWidth - leading - trailing)
        let inlineHeight = layoutInlineTokens(width: textWidth)
        // Compact means empty and unfocused, so nothing is typed in it yet: a
        // single 46pt capsule (grows only with Dynamic Type), the size of the
        // system's own message bars. Expanded keeps the fitted text height.
        let compactHeight = max(46, ceil(placeholder.font.lineHeight) + 24)
        let textHeight = isExpanded
            ? min(140, max(40, inlineHeight + 20, ceil(textView.sizeThatFits(CGSize(width: textWidth, height: .greatestFiniteMagnitude)).height)))
            : compactHeight - 16
        let tokensHeight: CGFloat = tokenItems.isEmpty ? 0 : hasThumbnails ? Self.thumbnailSize + 6 : 34
        let controlsHeight: CGFloat = isExpanded ? 44 : 0
        let total = 16 + tokensHeight + textHeight + controlsHeight
        glass.layer.cornerRadius = isExpanded ? 28 : total / 2
        var bottom = parent.bounds.height - max(8, closedBottom)
        if textView.isFirstResponder, let keyboardTop, keyboardTop < parent.bounds.height - parent.safeAreaInsets.bottom - 1 {
            bottom = min(bottom, keyboardTop - 6)
        }
        let panelGap: CGFloat = suggestionItems.isEmpty ? 0 : 8
        let availableHeight = max(0, bottom - total - parent.safeAreaInsets.top - 8 - panelGap)
        let panelHeight = suggestionItems.isEmpty ? 0 : min(248, CGFloat(suggestionItems.count) * 48 + 8, availableHeight)
        let composerY = panelHeight + panelGap
        frame = CGRect(x: anchorX, y: bottom - total - composerY, width: anchorWidth, height: total + composerY)
        glass.frame = CGRect(x: 0, y: composerY, width: anchorWidth, height: total)
        frost.layer.cornerRadius = glass.layer.cornerRadius
        frost.frame = glass.frame
        suggestionPanel.frame = CGRect(x: 0, y: 0, width: anchorWidth, height: panelHeight)
        suggestionPanel.isHidden = panelHeight == 0
        suggestions.frame = CGRect(x: 4, y: 4, width: anchorWidth - 8, height: max(0, panelHeight - 8))
        // Thumbnails sit 8pt in from the glass so their corners stay concentric with its 28pt ones.
        let tokensInset: CGFloat = hasThumbnails ? 8 : 12
        tokens.frame = CGRect(x: tokensInset, y: 8, width: anchorWidth - tokensInset * 2, height: tokensHeight)
        tokens.isHidden = tokenItems.isEmpty
        let rowY = 8 + tokensHeight
        textView.frame = CGRect(x: leading, y: rowY, width: textWidth, height: textHeight)
        textView.isScrollEnabled = textHeight >= 140
        alignInlineTokenBaseline()
        // UITextView's fitted height includes extra layout space. Align controls
        // to the actual text line rather than the bottom of that fitted box.
        let caret = textView.caretRect(for: textView.endOfDocument)
        let lineCenter = isExpanded ? min(max(caret.midY, 20), textHeight - 20) : textHeight / 2
        let placeholderHeight = textView.font?.lineHeight ?? 22
        placeholder.frame = CGRect(x: leading, y: rowY + lineCenter - placeholderHeight / 2, width: textWidth, height: placeholderHeight)
        placeholder.isHidden = !textView.text.isEmpty || !inlineTokenItems.isEmpty
        let controlsCenterY = isExpanded ? rowY + textHeight + controlsHeight / 2 : rowY + lineCenter
        attach.frame = CGRect(x: 2, y: controlsCenterY - 22, width: 44, height: 44)
        send.frame = CGRect(x: anchorWidth - 39, y: controlsCenterY - 16, width: 32, height: 32)
        send.isHidden = !showsSend
        var right = send.frame.minX - 6
        mode.isHidden = !isExpanded || mode.menu == nil
        if !mode.isHidden {
            right -= 44
            mode.frame = CGRect(x: right, y: controlsCenterY - 22, width: 44, height: 44)
        }
        options.isHidden = !isExpanded || (state["menu"] as? [JSObject] ?? []).isEmpty
        contextRing.isHidden = options.isHidden || contextRing.currentImage == nil
        let start = attach.isHidden ? 16 : attach.frame.maxX + 12
        contextRing.frame = CGRect(x: start - 10, y: controlsCenterY - 22, width: 44, height: 44)
        let labelX = contextRing.isHidden ? start : contextRing.frame.maxX + 2
        // Keep the close target beside the text even on wide screens. Long names shrink first.
        let available = max(0, right - labelX - 4)
        var labelWidth = available
        if activeActionID != nil {
            labelWidth = min(ceil(options.intrinsicContentSize.width), max(0, available - 60))
            dismissAction.frame = CGRect(x: labelX + labelWidth + 8, y: controlsCenterY - 22, width: 52, height: 44)
        }
        options.frame = CGRect(x: labelX, y: controlsCenterY - 22, width: labelWidth, height: 44)
        picker.frame = CGRect(x: -anchorX, y: -frame.minY, width: parent.bounds.width, height: bottom)
        contextPopover.frame = picker.frame
        if contextRing.isHidden { contextPopover.isHidden = true }
        if !contextPopover.isHidden { positionContextPopover() }
        let locked = submissionPending || state["submitting"] as? Bool == true
        // `disabled` blocks sending (see `send.isEnabled`), never typing. A new
        // chat is disabled until its agent reports models, a few seconds after
        // it opens: a non-editable UITextView swallowed every tap in that
        // window, and one tapped then (selectable, so it still took first
        // responder without a keyboard) expanded and folded again once editing
        // came back, so the keyboard only came up on the tap after that.
        // Disabling editing would also resign first responder and drop the keyboard.
        textView.isEditable = true
        attach.isEnabled = !locked
        options.isEnabled = !locked
        dismissAction.isEnabled = !locked
        mode.isEnabled = !locked
        if locked || options.isHidden { picker.isHidden = true }
        var config = UIButton.Configuration.filled()
        let action = primaryAction
        let icon = locked ? "ellipsis" : action == "stop" ? "stop.fill" : "arrow.up"
        config.image = UIImage(systemName: icon)
        config.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: action == "stop" ? 11 : 14, weight: .bold)
        config.baseBackgroundColor = composerBlue
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = .zero
        send.configuration = config
        // A draft never stops a turn, even if the agent cannot currently accept a follow-up.
        let canSubmit = action == "steer" ? state["canSteer"] as? Bool == true : hasDraft && state["disabled"] as? Bool != true
        send.isEnabled = !locked && (action == "stop" || canSubmit)
        send.accessibilityLabel = action == "stop" ? "Stop response" : action == "steer" ? "Send follow-up" : "Send message"
        layoutTokenButtons()
        layoutSuggestionButtons()
        if total != lastHeight {
            lastHeight = total
            onEvent?("resize", ["id": owner, "height": Double(total)])
        }
    }

    private static func isComposerAction(_ item: JSObject) -> Bool {
        let id = item["id"] as? String
        return id == "plan" || id == "goal"
    }

    @objc private func dismissActionTapped() {
        guard let activeActionID else { return }
        emitAction("dismiss:\(activeActionID)")
    }

    private func configureTools(_ items: [JSObject]) {
        activeActionID = items.first { Self.isComposerAction($0) && $0["selected"] as? Bool == true }?["id"] as? String
        dismissAction.isHidden = activeActionID == nil
        if let activeActionID {
            let isPlan = activeActionID == "plan"
            var badge = UIButton.Configuration.plain()
            badge.baseForegroundColor = composerBlue
            badge.background.backgroundColor = composerBlue.withAlphaComponent(0.14)
            badge.background.backgroundInsets = NSDirectionalEdgeInsets(top: 9, leading: 0, bottom: 9, trailing: 0)
            badge.background.cornerRadius = 13
            badge.contentInsets = .zero
            badge.image = (isPlan ? ComposerGlyph.thinking : .goal).image(size: 20)
            badge.imagePadding = 4
            badge.attributedTitle = AttributedString("×", attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 16, weight: .semibold)]))
            dismissAction.configuration = badge
            dismissAction.accessibilityLabel = isPlan ? "Turn off plan mode" : "Turn off goal mode"
        }

        let modes = items.first { $0["id"] as? String == "mode" }
        let choices = modes?["children"] as? [JSObject] ?? []
        let selected = choices.first { $0["selected"] as? Bool == true }
        let symbol = selected?["symbol"] as? String ?? "mode"
        let glyph = ComposerGlyph(rawValue: symbol)
        mode.tintColor = glyph == .warning ? .systemOrange : .label
        mode.setImage(glyph?.image(size: 26) ?? UIImage(systemName: symbol), for: .normal)
        mode.accessibilityValue = selected?["title"] as? String
        mode.menu = choices.isEmpty ? nil : UIMenu(title: "Mode", children: menuElements(choices))

        let model = state["modelTitle"] as? String ?? "Model"
        let effort = items.first { $0["id"] as? String == "thinking" }
        let levels = effort?["children"] as? [JSObject] ?? []
        let current = levels.first { $0["selected"] as? Bool == true }?["title"] as? String
        let fast = items.first { $0["id"] as? String == "fast" }
        let isFast = fast?["selected"] as? Bool == true
        options.accessibilityValue = [model, current, isFast ? "Fast" : nil].compactMap { $0 }.joined(separator: " ")
        options.setAttributedTitle(Self.modelText(model, effort: nil, fast: isFast, size: 15), for: .normal)
        let hasSlider = levels.count > 1 && levels.contains { $0["disabled"] as? Bool != true }
        let main = items.filter { item in
            let id = item["id"] as? String
            return !Self.isComposerAction(item) && id != "mode" && (!hasSlider || (id != "thinking" && id != "fast"))
        }
        let menu = UIMenu(children: menuElements(main))
        if hasSlider {
            options.menu = nil
            picker.configure(model: model, menu: menu, levels: levels, fast: fast)
        } else {
            picker.isHidden = true
            options.menu = menu
        }
        options.showsMenuAsPrimaryAction = !hasSlider
    }

    static func modelText(_ model: String, effort: String?, fast: Bool, size: CGFloat) -> NSAttributedString {
        let title = NSMutableAttributedString(string: model, attributes: [
            .foregroundColor: UIColor.label, .font: UIFont.systemFont(ofSize: size, weight: .semibold)
        ])
        if let effort, !effort.isEmpty {
            title.append(NSAttributedString(string: " " + effort, attributes: [
                .foregroundColor: UIColor.secondaryLabel, .font: UIFont.systemFont(ofSize: size - 1, weight: .medium)
            ]))
        }
        if fast {
            let bolt = NSTextAttachment()
            bolt.image = UIImage(systemName: "bolt.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: size - 3))?.withTintColor(composerBlue, renderingMode: .alwaysOriginal)
            title.append(NSAttributedString(string: " "))
            title.append(NSAttributedString(attachment: bolt))
        }
        return title
    }

    private static func ring(_ fraction: Double?) -> UIImage? {
        guard let fraction else { return nil }
        return UIGraphicsImageRenderer(size: CGSize(width: 24, height: 24)).image { _ in
            let arc = UIBezierPath(ovalIn: CGRect(x: 1, y: 1, width: 22, height: 22))
            arc.lineWidth = 2
            UIColor.black.withAlphaComponent(0.14).setStroke()
            arc.stroke()
            guard fraction > 0 else { return }
            let used = UIBezierPath(arcCenter: CGPoint(x: 12, y: 12), radius: 11,
                                    startAngle: -.pi / 2, endAngle: -.pi / 2 + 2 * .pi * fraction, clockwise: true)
            used.lineWidth = 2
            used.lineCapStyle = .round
            UIColor.black.setStroke()
            used.stroke()
        }.withRenderingMode(.alwaysTemplate)
    }

    private func positionContextPopover() {
        contextPopover.anchor = contextRing.convert(contextRing.bounds, to: contextPopover)
    }

    @objc private func showContext() {
        positionContextPopover()
        contextPopover.present()
    }

    @objc private func showModelPicker() {
        guard options.menu == nil else { return }
        picker.present()
    }

    // The picker covers the composer and the space above it, leaving the keyboard in place.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        (!picker.isHidden && picker.frame.contains(point)) ||
            (!contextPopover.isHidden && contextPopover.frame.contains(point)) ||
            super.point(inside: point, with: event)
    }

    private func menuElements(_ items: [JSObject]) -> [UIMenuElement] {
        items.map { item in
            let title = item["title"] as? String ?? ""
            let image = (item["symbol"] as? String).flatMap { ComposerGlyph(rawValue: $0)?.image() ?? UIImage(systemName: $0) }
            if let children = item["children"] as? [JSObject] {
                if item["id"] as? String == "models" {
                    return UIMenu(title: "", options: .displayInline, children: menuElements(children))
                }
                return UIMenu(title: title, image: image, children: menuElements(children))
            }
            return UIAction(title: title, image: image, attributes: item["disabled"] as? Bool == true ? .disabled : [], state: item["selected"] as? Bool == true ? .on : .off) { [weak self] _ in
                guard let self else { return }
                self.emitAction(item["id"] as? String ?? "")
            }
        }
    }

    private func rebuildTokens() {
        tokens.subviews.forEach { $0.removeFromSuperview() }
        inlineTokens.subviews.forEach { $0.removeFromSuperview() }
        for item in tokenItems {
            guard let thumbnail = item.thumbnail, let image = Self.decodeImage(thumbnail) else { continue }
            tokens.addSubview(thumbnailTile(id: item.id, title: item.title, image: image))
        }
        for item in tokenItems where item.thumbnail == nil {
            let button = UIButton(type: .system)
            var config = UIButton.Configuration.tinted()
            config.title = item.title
            config.image = UIImage(systemName: "xmark.circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .medium))
            config.imagePlacement = .trailing
            config.imagePadding = 6
            config.cornerStyle = .capsule
            config.baseForegroundColor = .secondaryLabel
            config.titleLineBreakMode = .byTruncatingTail
            config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
                var outgoing = incoming
                outgoing.font = .systemFont(ofSize: 14, weight: .medium)
                return outgoing
            }
            button.configuration = config
            button.accessibilityLabel = "Remove \(item.title)"
            button.addAction(UIAction { [weak self] _ in self?.emitAction(item.id) }, for: .touchUpInside)
            tokens.addSubview(button)
        }
        for item in inlineTokenItems {
            let button = ComposerItemButton(title: item.title, icon: item.icon, inline: true)
            button.setArtwork(icons[item.icon])
            button.addAction(UIAction { [weak self] _ in self?.emitAction(item.id) }, for: .touchUpInside)
            inlineTokens.addSubview(button)
        }
    }

    func focusEditor() {
        guard superview != nil, !isHidden else { return }
        textView.becomeFirstResponder()
    }

    /// Reserve space in the text container so the caret and prose flow beside the tokens.
    private func layoutInlineTokens(width: CGFloat) -> CGFloat {
        let rowHeight = max(28, ceil(textView.font?.lineHeight ?? 22))
        var x: CGFloat = 0
        var y: CGFloat = 0
        for button in inlineTokens.subviews {
            let tokenWidth = button.sizeThatFits(CGSize(width: max(40, width - 32), height: rowHeight)).width
            if x > 0 && x + tokenWidth > width - 24 {
                x = 0
                y += rowHeight
            }
            button.frame = CGRect(x: x, y: y, width: tokenWidth, height: rowHeight)
            x += tokenWidth + 6
        }
        // Keep complete rows above the first line. Only the last row shares its space with text.
        let height = x > 0 ? y + rowHeight : 0
        inlineTokens.frame = CGRect(x: 0, y: 10, width: width, height: height)
        let inset: CGFloat = x > 0 ? 14 : 10
        textView.textContainerInset = UIEdgeInsets(top: inset + y, left: 0, bottom: inset, right: 0)
        let firstLine = CGRect(x: 0, y: 0, width: min(width, x), height: 1)
        textView.textContainer.exclusionPaths = x > 0 ? [UIBezierPath(rect: firstLine)] : []
        return height
    }

    private func alignInlineTokenBaseline() {
        guard let last = inlineTokens.subviews.last else { return }
        let caret = textView.caretRect(for: textView.beginningOfDocument)
        inlineTokens.frame.origin.y = caret.midY - last.frame.midY
    }

    private func layoutTokenButtons() {
        var x: CGFloat = 0
        let rowHeight = tokens.bounds.height
        for view in tokens.subviews {
            if view.tag == Self.thumbnailTag {
                view.frame = CGRect(x: x, y: 0, width: Self.thumbnailSize, height: Self.thumbnailSize)
                x += Self.thumbnailSize + 8
            } else if let button = view as? UIButton {
                let width = min(220, button.sizeThatFits(CGSize(width: 220, height: 28)).width)
                button.frame = CGRect(x: x, y: (rowHeight - 28) / 2, width: width, height: 28)
                x += width + 6
            }
        }
        tokens.contentSize = CGSize(width: x, height: rowHeight)
    }

    private static let thumbnailTag = 0x7468
    private static func decodeImage(_ dataURL: String) -> UIImage? {
        guard let comma = dataURL.firstIndex(of: ","),
              let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }

    /// An image attachment as a rounded tile with a remove button in its corner.
    private func thumbnailTile(id: String, title: String, image: UIImage) -> UIView {
        let size = Self.thumbnailSize
        let tile = UIView(frame: CGRect(x: 0, y: 0, width: size, height: size))
        tile.tag = Self.thumbnailTag
        let imageView = UIImageView(image: image)
        imageView.frame = tile.bounds
        imageView.contentMode = .scaleAspectFill
        imageView.clipsToBounds = true
        imageView.layer.cornerRadius = 20
        imageView.layer.cornerCurve = .continuous
        tile.addSubview(imageView)
        let preview = UIButton(type: .custom)
        preview.frame = tile.bounds
        preview.accessibilityLabel = "Preview \(title)"
        preview.addAction(UIAction { [weak self] _ in self?.emitAction("preview:\(id)") }, for: .touchUpInside)
        tile.addSubview(preview)
        let remove = UIButton(type: .system)
        var config = UIButton.Configuration.filled()
        config.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: 10, weight: .bold))
        config.baseBackgroundColor = UIColor.black.withAlphaComponent(0.55)
        config.baseForegroundColor = .white
        config.cornerStyle = .capsule
        config.contentInsets = .zero
        remove.configuration = config
        remove.frame = CGRect(x: size - 24 - 6, y: 6, width: 24, height: 24)
        remove.accessibilityLabel = "Remove \(title)"
        remove.addAction(UIAction { [weak self] _ in self?.emitAction(id) }, for: .touchUpInside)
        tile.addSubview(remove)
        return tile
    }

    private func rebuildSuggestions() {
        suggestions.subviews.compactMap { $0 as? ComposerItemButton }.forEach { $0.removeFromSuperview() }
        suggestions.contentOffset = .zero
        for item in suggestionItems {
            guard let id = item["id"] as? String, let title = item["title"] as? String else { continue }
            let type = item["type"] as? String
            let hint = type?.capitalized ?? item["subtitle"] as? String
            let button = ComposerItemButton(title: title, icon: item["icon"] as? String ?? "", hint: hint, inline: false)
            button.setArtwork(icons[button.iconKey])
            button.addAction(UIAction { [weak self] _ in self?.emitAction("suggestion:\(id)") }, for: .touchUpInside)
            suggestions.addSubview(button)
        }
    }

    private func layoutSuggestionButtons() {
        for (index, button) in suggestions.subviews.compactMap({ $0 as? ComposerItemButton }).enumerated() {
            button.frame = CGRect(x: 0, y: CGFloat(index) * 48, width: suggestions.bounds.width, height: 48)
        }
        suggestions.contentSize = CGSize(width: suggestions.bounds.width, height: CGFloat(suggestionItems.count) * 48)
    }

    func textViewDidChange(_ textView: UITextView) {
        contextPopover.isHidden = true
        guard !applyingText else { return }
        revision += 1
        // A new line grows the glass upward over the transcript, but the page only
        // makes room for it after the `resize` event crosses the bridge, a few
        // frames later. Snapping here and leaving the page to follow read as a
        // shake: the glass jumped, then the messages did. Instead both slide over
        // the same 0.2s ease-out (NativeChatComposer's spacer transition).
        if UIAccessibility.isReduceMotionEnabled {
            refresh()
        } else {
            UIView.animate(withDuration: Self.growDuration, delay: 0, options: [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction]) {
                self.refresh()
            }
        }
        scheduleChange()
    }
    func textViewDidChangeSelection(_ textView: UITextView) {
        if !applyingText { scheduleChange() }
    }
    func textViewDidBeginEditing(_ textView: UITextView) { refresh() }
    func textViewDidEndEditing(_ textView: UITextView) {
        keyboardTop = nil
        picker.isHidden = true
        contextPopover.isHidden = true
        flushChange()
        refresh()
    }

    func textPasteConfigurationSupporting(_ supporting: UITextPasteConfigurationSupporting, transform item: UITextPasteItem) {
        guard state["allowAttachments"] as? Bool == true,
              item.itemProvider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else {
            item.setDefaultResult()
            return
        }
        onImageItem?(item.itemProvider, owner)
        item.setNoResult()
    }

    private func scheduleChange() {
        draftSync?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.flushChange() }
        draftSync = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1, execute: work)
    }

    private var snapshot: JSObject {
        ["id": owner, "text": textView.text ?? "", "revision": revision, "cursor": textView.selectedRange.location]
    }

    func flushChange() {
        draftSync?.cancel()
        guard !owner.isEmpty, textView.markedTextRange == nil else { return }
        onEvent?("change", snapshot)
    }

    @objc private func sendTapped() {
        guard send.isEnabled, textView.markedTextRange == nil else { return }
        emitSubmit(primaryAction)
    }

    private func emitSubmit(_ action: String) {
        flushChange()
        var data = snapshot
        data["action"] = action
        if action == "send" {
            submissionPending = true
            if state["keepTextOnSend"] as? Bool != true {
                sentText = textView.text
                applyingText = true
                textView.text = ""
                applyingText = false
            }
        }
        if action != "stop" {
            // Folds alongside the keyboard (same curve), without waiting for the page to clear the draft.
            UIView.animate(withDuration: 0.25, delay: 0, options: [UIView.AnimationOptions(rawValue: 7 << 16), .beginFromCurrentState, .allowUserInteraction]) {
                self.textView.resignFirstResponder()
                self.refresh()
            }
        }
        onEvent?("submit", data)
    }
    private func emitAction(_ action: String) {
        if action.hasPrefix("model:") || action.hasPrefix("agent:") || action == "goal" || action == "plan" { picker.isHidden = true }
        flushChange()
        var data = snapshot
        data["action"] = action
        onEvent?("action", data)
    }

    @objc private func keyboardChanged(_ notification: Notification) {
        guard textView.isFirstResponder, let parent = superview, let screen = parent.window?.screen,
              let endFrame = notification.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        let overlap = parent.bounds.intersection(parent.convert(endFrame, from: screen.coordinateSpace))
        keyboardTop = overlap.isEmpty ? nil : overlap.minY
        let duration = notification.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0.25
        let curve = notification.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? 7
        UIView.animate(withDuration: duration, delay: 0, options: [UIView.AnimationOptions(rawValue: curve << 16), .beginFromCurrentState, .allowUserInteraction]) {
            self.refresh()
        }
    }
}

/// An overlay on the editor keeps the keyboard and insertion point intact.
private final class ContextPopover: UIControl {
    private let card = UIVisualEffectView()
    private let progress = UIProgressView(progressViewStyle: .default)
    private let percent = UILabel()
    private let used = UILabel()
    private let remaining = UILabel()
    var anchor: CGRect = .zero { didSet { setNeedsLayout() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        accessibilityViewIsModal = true
        addAction(UIAction { [weak self] _ in self?.isHidden = true }, for: .touchUpInside)
        if #available(iOS 26.0, *) { card.effect = UIGlassEffect(style: .regular) }
        else { card.effect = UIBlurEffect(style: .systemThickMaterial) }
        card.layer.cornerRadius = 20
        card.layer.cornerCurve = .continuous
        card.clipsToBounds = true
        addSubview(card)

        func row(_ text: String, _ value: UILabel, header: Bool = false) -> UIStackView {
            let label = UILabel()
            label.text = text
            label.font = .systemFont(ofSize: header ? 15 : 14, weight: header ? .semibold : .regular)
            label.textColor = header ? .label : .secondaryLabel
            value.font = .monospacedDigitSystemFont(ofSize: 14, weight: header ? .semibold : .medium)
            value.textColor = header ? composerBlue : .label
            value.textAlignment = .right
            value.adjustsFontSizeToFitWidth = true
            value.minimumScaleFactor = 0.8
            let line = UIStackView(arrangedSubviews: [label, value])
            line.spacing = 8
            return line
        }
        progress.progressTintColor = composerBlue
        progress.trackTintColor = .tertiarySystemFill
        let stack = UIStackView(arrangedSubviews: [
            row("Context window", percent, header: true), progress,
            row("Tokens used", used), row("Available", remaining),
        ])
        stack.axis = .vertical
        stack.distribution = .equalSpacing
        stack.translatesAutoresizingMaskIntoConstraints = false
        card.contentView.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: card.contentView.topAnchor, constant: 14),
            stack.bottomAnchor.constraint(equalTo: card.contentView.bottomAnchor, constant: -14),
            stack.leadingAnchor.constraint(equalTo: card.contentView.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: card.contentView.trailingAnchor, constant: -16),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    func configure(_ data: JSObject, fraction: Double) {
        percent.text = data["percent"] as? String
        used.text = data["used"] as? String
        remaining.text = data["remaining"] as? String
        progress.progress = Float(fraction)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let width = min(254, max(0, bounds.width - 24))
        let left = max(12, min(anchor.midX - width / 2, bounds.width - width - 12))
        card.frame = CGRect(x: left, y: max(safeAreaInsets.top, anchor.minY - 124), width: width, height: 116)
    }

    func present() {
        isHidden = false
        layoutIfNeeded()
        UIAccessibility.post(notification: .layoutChanged, argument: percent)
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        card.alpha = 0
        card.transform = CGAffineTransform(translationX: 0, y: 6)
        UIView.animate(withDuration: 0.18) {
            self.card.alpha = 1
            self.card.transform = .identity
        }
    }

    override func accessibilityPerformEscape() -> Bool {
        isHidden = true
        return true
    }
}

/// Discrete effort stops, with a full-height track and a single save on release.
private final class EffortSlider: UIControl {
    private let fill = UIView()
    private let thumb = UIView()
    private let feedback = UISelectionFeedbackGenerator()
    private var dots: [UIView] = []
    private var origin = 0
    private(set) var index = 0

    func configure(count: Int, selected: Int) {
        if dots.count != count {
            dots.forEach { $0.removeFromSuperview() }
            fill.backgroundColor = composerBlue
            addSubview(fill)
            dots = (0..<count).map { _ in
                let dot = UIView()
                dot.layer.cornerRadius = 6
                addSubview(dot)
                return dot
            }
            thumb.backgroundColor = .white
            thumb.layer.shadowOffset = CGSize(width: 0, height: 2)
            thumb.layer.shadowRadius = 4
            thumb.layer.shadowOpacity = 0.16
            addSubview(thumb)
            subviews.forEach { $0.isUserInteractionEnabled = false }
        } else if isTracking { return }
        index = selected
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard dots.count > 1 else { return }
        let r = bounds.height / 2
        let step = (bounds.width - bounds.height) / CGFloat(dots.count - 1)
        let x = CGFloat(index) * step
        fill.frame = CGRect(x: 0, y: 0, width: x + 2 * r, height: 2 * r)
        fill.layer.cornerRadius = r
        for (i, dot) in dots.enumerated() {
            dot.center = CGPoint(x: r + CGFloat(i) * step, y: r)
            dot.bounds.size = CGSize(width: 12, height: 12)
            dot.backgroundColor = i <= index ? UIColor.white.withAlphaComponent(0.22) : .tertiaryLabel
        }
        thumb.bounds.size = CGSize(width: 2 * r - 8, height: 2 * r - 8)
        thumb.center = CGPoint(x: x + r, y: r)
        thumb.layer.cornerRadius = r - 4
    }

    private func select(_ next: Int) {
        guard next != index, dots.indices.contains(next) else { return }
        index = next
        feedback.selectionChanged()
        setNeedsLayout()
        UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.24,
                       delay: 0, usingSpringWithDamping: 0.84, initialSpringVelocity: 0,
                       options: [.beginFromCurrentState, .allowUserInteraction]) {
            self.layoutIfNeeded()
        }
        sendActions(for: .valueChanged)
    }

    private func move(_ touch: UITouch) {
        let fraction = (touch.location(in: self).x - bounds.height / 2) / max(1, bounds.width - bounds.height)
        select(Int((max(0, min(1, fraction)) * CGFloat(dots.count - 1)).rounded()))
    }

    override func beginTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        origin = index
        feedback.prepare()
        move(touch)
        return true
    }
    override func continueTracking(_ touch: UITouch, with event: UIEvent?) -> Bool {
        move(touch)
        return true
    }
    override func endTracking(_ touch: UITouch?, with event: UIEvent?) {
        if let touch { move(touch) }
        if index != origin { sendActions(for: .primaryActionTriggered) }
    }
    override func cancelTracking(with event: UIEvent?) { select(origin) }
    override func accessibilityIncrement() {
        select(index + 1)
        sendActions(for: .primaryActionTriggered)
    }
    override func accessibilityDecrement() {
        select(index - 1)
        sendActions(for: .primaryActionTriggered)
    }
}

/// The keyboard stays with the text view. Preview effort locally while dragging
/// and send just the final level through the normal chat settings action.
private final class ComposerModelPicker: UIControl {
    private let backdrop = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
    private let fade = CAGradientLayer()
    private let title = UIButton(type: .custom)
    private let fast = UIButton(type: .system)
    private let capsule = UIVisualEffectView()
    private let slider = EffortSlider()
    private var model = ""
    private var levels: [JSObject] = []
    var onAction: ((String) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        accessibilityViewIsModal = true
        addTarget(self, action: #selector(close), for: .touchUpInside)
        backdrop.isUserInteractionEnabled = false
        fade.colors = [UIColor.clear.cgColor, UIColor.black.cgColor]
        fade.locations = [0, 0.65]
        backdrop.layer.mask = fade
        addSubview(backdrop)
        if #available(iOS 26.0, *) { capsule.effect = UIGlassEffect(style: .regular) }
        else { capsule.effect = UIBlurEffect(style: .systemThickMaterial) }
        capsule.layer.cornerRadius = 32
        capsule.clipsToBounds = true
        addSubview(capsule)
        capsule.contentView.addSubview(slider)
        slider.accessibilityLabel = "Reasoning effort"
        slider.backgroundColor = .clear
        slider.isAccessibilityElement = true
        slider.accessibilityTraits = .adjustable
        slider.addTarget(self, action: #selector(updateTitle), for: .valueChanged)
        slider.addTarget(self, action: #selector(commit), for: .primaryActionTriggered)
        title.showsMenuAsPrimaryAction = true
        title.tintColor = .secondaryLabel
        title.semanticContentAttribute = .forceRightToLeft
        title.setImage(UIImage(systemName: "chevron.right", withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .bold)), for: .normal)
        title.titleLabel?.adjustsFontSizeToFitWidth = true
        title.titleLabel?.minimumScaleFactor = 0.7
        addSubview(title)
        fast.accessibilityLabel = "Fast mode"
        fast.addAction(UIAction { [weak self] _ in self?.onAction?("fast") }, for: .touchUpInside)
        addSubview(fast)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    func present() {
        isHidden = false
        layoutIfNeeded()
        guard !UIAccessibility.isReduceMotionEnabled else { return }
        capsule.transform = CGAffineTransform(translationX: 0, y: 12).scaledBy(x: 0.91, y: 0.86)
        title.transform = CGAffineTransform(translationX: 0, y: 18)
        fast.transform = title.transform
        UIView.animate(withDuration: 0.32, delay: 0, usingSpringWithDamping: 0.83, initialSpringVelocity: 0,
                       options: [.allowUserInteraction, .beginFromCurrentState]) {
            self.capsule.transform = .identity
            self.title.transform = .identity
            self.fast.transform = .identity
        }
    }

    func configure(model: String, menu: UIMenu, levels: [JSObject], fast option: JSObject?) {
        self.model = model
        title.menu = menu
        fast.isHidden = option == nil
        fast.isEnabled = option?["disabled"] as? Bool != true
        fast.isSelected = option?["selected"] as? Bool == true
        fast.tintColor = fast.isSelected ? composerBlue : .label
        fast.setImage(UIImage(systemName: fast.isSelected ? "bolt.fill" : "bolt"), for: .normal)
        self.levels = levels
        restoreSelection()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        backdrop.frame = CGRect(x: 0, y: bounds.height - 260, width: bounds.width, height: 260)
        fade.frame = backdrop.bounds
        let width = min(bounds.width - 56, 420)
        capsule.frame = CGRect(x: (bounds.width - width) / 2, y: bounds.height - 68, width: width, height: 64)
        slider.frame = capsule.bounds.insetBy(dx: 12, dy: 9)
        let inset = capsule.frame.minX + (fast.isHidden ? 0 : 44)
        title.frame = CGRect(x: inset, y: capsule.frame.minY - 54, width: max(0, bounds.width - 2 * inset), height: 44)
        fast.frame = CGRect(x: capsule.frame.maxX - 40, y: title.frame.minY, width: 44, height: 44)
    }

    private func restoreSelection() {
        let selected = levels.firstIndex { $0["selected"] as? Bool == true } ?? 0
        slider.configure(count: levels.count, selected: selected)
        updateTitle()
    }

    @objc private func updateTitle() {
        guard levels.indices.contains(slider.index) else { return }
        let effort = levels[slider.index]["title"] as? String
        slider.accessibilityValue = effort
        let text = NativeComposerView.modelText(model, effort: effort, fast: false, size: 20)
        let label = NSMutableAttributedString(attributedString: text)
        label.append(NSAttributedString(string: " "))
        title.setAttributedTitle(label, for: .normal)
    }

    @objc private func commit() {
        updateTitle()
        let choice = levels[slider.index]
        if choice["selected"] as? Bool != true, choice["disabled"] as? Bool != true,
           let id = choice["id"] as? String { onAction?(id) }
    }

    @objc private func close() {
        isHidden = true
        restoreSelection()
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }
}

/// Composer icons share the tab bar's 24-unit grid and rounded strokes.
/// Menu items name them by `symbol`, with SF Symbols as a fallback.
enum ComposerGlyph: String {
    case model, thinking, mode, fast, goal
    case approval, approved, plan, warning, preapproved, workspace, edit, read, ask, agent

    func image(size: CGFloat = 22) -> UIImage {
        let image = UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { context in
            let ctx = context.cgContext
            ctx.scaleBy(x: size / 24, y: size / 24)
            switch self {
            case .thinking, .fast, .goal, .approval: ctx.setLineWidth(1.75)
            default: ctx.setLineWidth(2)
            }
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            UIColor.black.setStroke()
            UIColor.black.setFill()
            let (strokes, fills) = shapes()
            ctx.addPath(strokes)
            ctx.strokePath()
            if let fills {
                ctx.addPath(fills)
                ctx.fillPath()
            }
        }
        return self == .warning
            ? image.withTintColor(.systemOrange, renderingMode: .alwaysOriginal)
            : image.withRenderingMode(.alwaysTemplate)
    }

    /// Stroked marks, filled marks. Angles grow clockwise on screen (y down).
    private func shapes() -> (CGPath, CGPath?) {
        func radians(_ degrees: CGFloat) -> CGFloat { degrees * .pi / 180 }
        func point(_ center: CGPoint, _ radius: CGFloat, _ degrees: CGFloat) -> CGPoint {
            CGPoint(x: center.x + radius * cos(radians(degrees)), y: center.y + radius * sin(radians(degrees)))
        }
        func dot(_ center: CGPoint, _ radius: CGFloat) -> CGPath {
            CGPath(ellipseIn: CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2), transform: nil)
        }
        let path = CGMutablePath()
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
        func line(_ points: (CGFloat, CGFloat)...) {
            path.addLines(between: points.map { p($0.0, $0.1) })
        }
        switch self {
        case .model:
            // A cube.
            path.addLines(between: [
                CGPoint(x: 12, y: 3.25), CGPoint(x: 19.75, y: 7.6), CGPoint(x: 19.75, y: 16.4),
                CGPoint(x: 12, y: 20.75), CGPoint(x: 4.25, y: 16.4), CGPoint(x: 4.25, y: 7.6),
            ])
            path.closeSubpath()
            path.addLines(between: [CGPoint(x: 4.25, y: 7.6), CGPoint(x: 12, y: 11.95), CGPoint(x: 19.75, y: 7.6)])
            path.move(to: CGPoint(x: 12, y: 11.95))
            path.addLine(to: CGPoint(x: 12, y: 20.75))
            return (path, nil)

        case .thinking:
            // A light bulb with a glint, its base below.
            let center = CGPoint(x: 12, y: 9.75)
            path.addArc(center: center, radius: 6.5, startAngle: radians(130), endAngle: radians(410), clockwise: false)
            path.addLine(to: CGPoint(x: 14.6, y: 17))
            path.addLine(to: CGPoint(x: 9.4, y: 17))
            path.closeSubpath()
            path.move(to: CGPoint(x: 9.75, y: 20))
            path.addLine(to: CGPoint(x: 14.25, y: 20))
            path.move(to: point(center, 3.4, 195))
            path.addArc(center: center, radius: 3.4, startAngle: radians(195), endAngle: radians(262), clockwise: false)
            return (path, nil)

        case .mode:
            // A switch, knob to the right.
            path.addRoundedRect(in: CGRect(x: 2.75, y: 6.75, width: 18.5, height: 10.5), cornerWidth: 5.25, cornerHeight: 5.25)
            return (path, dot(CGPoint(x: 16, y: 12), 2.6))

        case .fast:
            // A bolt.
            path.addLines(between: [
                CGPoint(x: 13.25, y: 3), CGPoint(x: 5.5, y: 13.25), CGPoint(x: 11.5, y: 13.25),
                CGPoint(x: 10.75, y: 21), CGPoint(x: 18.5, y: 10.75), CGPoint(x: 12.5, y: 10.75),
            ])
            path.closeSubpath()
            return (path, nil)

        case .goal:
            // A target.
            let center = CGPoint(x: 12, y: 12)
            path.addPath(dot(center, 8.5))
            path.addPath(dot(center, 4.5))
            return (path, dot(center, 1.5))

        case .approval:
            // Close the outline at the thumb before drawing the finger dividers.
            // A move inside the outline would close the palm across a finger.
            line((7, 13.5), (7, 5.5))
            let fingerTops: [CGFloat] = [5.5, 3.8, 4.6, 7]
            for (index, top) in fingerTops.enumerated() {
                let x = 7 + CGFloat(index) * 3.25
                path.addArc(center: p(x + 1.625, top), radius: 1.625, startAngle: .pi, endAngle: 2 * .pi, clockwise: false)
            }
            path.addLine(to: p(20, 14))
            path.addCurve(to: p(13, 21.5), control1: p(20, 18.8), control2: p(17.5, 21.5))
            path.addQuadCurve(to: p(7, 18.5), control: p(9, 21.5))
            path.addLine(to: p(2.8, 12.8))
            path.addCurve(to: p(5.5, 11.2), control1: p(1.5, 10.7), control2: p(4.1, 9.3))
            path.closeSubpath()
            for index in 1..<fingerTops.count {
                let x = 7 + CGFloat(index) * 3.25
                line((x, max(fingerTops[index - 1], fingerTops[index])), (x, 11))
            }
        case .approved, .warning, .preapproved:
            // Same outline for automatic review, unrestricted and pre-approved access.
            path.move(to: p(11, 2.7))
            path.addQuadCurve(to: p(13, 2.7), control: p(12, 2.25))
            path.addLine(to: p(18.5, 5))
            path.addQuadCurve(to: p(20, 7.2), control: p(20, 5.6))
            path.addLine(to: p(20, 13))
            path.addCurve(to: p(13, 21.2), control1: p(20, 17), control2: p(17.5, 19.3))
            path.addQuadCurve(to: p(11, 21.2), control: p(12, 21.7))
            path.addCurve(to: p(4, 13), control1: p(6.5, 19.3), control2: p(4, 17))
            path.addLine(to: p(4, 7.2))
            path.addQuadCurve(to: p(5.5, 5), control: p(4, 5.6))
            path.closeSubpath()
            if self == .approved {
                line((8.25, 9), (10.5, 11.25), (8.25, 13.5))
                line((13.25, 13.5), (15.9, 13.5))
            } else if self == .preapproved {
                line((8, 11.5), (11, 14.5), (16, 9))
            } else {
                line((12, 8), (12, 11.5))
                return (path, dot(p(12, 15.25), 1.2))
            }
        case .plan:
            // A checklist with two completed steps.
            path.addRoundedRect(in: CGRect(x: 4, y: 3, width: 16, height: 18), cornerWidth: 4, cornerHeight: 4)
            for y: CGFloat in [9, 15] {
                line((7, y), (8.5, y + 1.5), (11, y - 1.5))
                line((14, y), (17, y))
            }
        case .workspace:
            line((3, 9), (3, 6), (9, 6), (11, 8), (19, 8))
            path.addQuadCurve(to: p(21, 10), control: p(21, 8))
            path.addLine(to: p(21, 17))
            path.addQuadCurve(to: p(18, 20), control: p(21, 20))
            path.addLine(to: p(6, 20))
            path.addQuadCurve(to: p(3, 17), control: p(3, 20))
            path.closeSubpath()
            line((9, 14), (11, 16), (15, 12))
        case .edit:
            line((4, 20), (5, 15), (16, 4))
            path.addCurve(to: p(20, 8), control1: p(19, 1), control2: p(23, 5))
            path.addLine(to: p(9, 19))
            path.closeSubpath()
            line((14, 6), (18, 10))
            line((14, 20), (20, 20))
        case .read:
            path.move(to: p(2, 12))
            path.addCurve(to: p(22, 12), control1: p(7, 3), control2: p(17, 3))
            path.addCurve(to: p(2, 12), control1: p(17, 21), control2: p(7, 21))
            path.addPath(dot(p(12, 12), 3))
        case .ask:
            path.move(to: p(5, 17))
            path.addCurve(to: p(12, 3.5), control1: p(0, 11), control2: p(4, 3.5))
            path.addCurve(to: p(12, 20), control1: p(24, 3.5), control2: p(24, 20))
            path.addLine(to: p(9, 19.5))
            path.addLine(to: p(4, 21))
            path.closeSubpath()
            path.move(to: p(10, 9))
            path.addCurve(to: p(12, 12.5), control1: p(11, 5), control2: p(18, 8))
            return (path, dot(p(12, 15.5), 1))
        case .agent:
            path.addRoundedRect(in: CGRect(x: 3, y: 6, width: 18, height: 14), cornerWidth: 5, cornerHeight: 5)
            line((12, 3), (12, 6))
            line((8.5, 12), (8.5, 14))
            line((15.5, 12), (15.5, 14))
        }
        return (path, nil)
    }
}
