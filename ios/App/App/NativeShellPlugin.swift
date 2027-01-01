import Foundation
import Capacitor

/// JS ↔ native tab bar bridge, exposed as `NativeShell`.
///
/// The web app keeps owning navigation state; the native bar is a view of it.
///   - `configure({ tabs })` picks which tabs show (in order) with their
///     localized titles, and returns the space the bar currently takes from
///     the bottom.
///   - `selectTab({ tab })` mirrors a JS-initiated switch (deep link, back).
///   - `setTabBarVisible({ visible })` hides the bar for immersive screens,
///     the keyboard, and full-screen overlays that would otherwise slide in
///     *under* it.
///   - `setTopBar({ mode, title, subtitle, unread, busy })` drives the
///     navigation bar: `context` = project › workspace title + inbox bell,
///     `back` = a lone back button (open conversation), `assistant` = the
///     assistant's name + status capsule and an Activity button, `hidden`.
///   - Events: `tabSelected { tab }` on a tap, `layout { tabBarInset }` when the
///     bar's height changes, `topBarLayout { height }` when the navigation
///     bar's does, `topBarAction { action }` for `context` / `inbox` / `back` /
///     `assistantProfile` taps.
///
/// See `src/lib/native.ts` for the JS side.
@objc(NativeShellPlugin)
public class NativeShellPlugin: CAPPlugin, CAPBridgedPlugin, UIGestureRecognizerDelegate {
    public let identifier = "NativeShellPlugin"
    public let jsName = "NativeShell"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setChatSwipeTarget", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishChatSwipe", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "capturePage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "revealPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configure", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "selectTab", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTabBarVisible", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setTopBar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentContextSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAppearance", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentAgentSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateAgentSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissAgentSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentPickerSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentInfoSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "presentInboxSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "updateInboxSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "dismissInboxSheet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "promptText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "armMessageMenu", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disarmMessageMenu", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "copyText", returnType: CAPPluginReturnPromise),
    ]

    /// The live inbox sheet, while one is up.
    private var inboxModel: InboxSheetModel?
    private var inboxDismisser: SheetDismisser?
    private weak var agentSheet: AgentSheetModel?
    private let messageMenu = MessageMenuController()

    private var presenter: UIViewController? { bridge?.viewController?.parent }

    private var shell: ShellChromeController? {
        (bridge?.viewController?.parent as? ShellRootController)?.chrome
    }

    private func onMain(_ call: CAPPluginCall, _ body: @escaping (ShellChromeController) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let shell = self?.shell else {
                call.reject("Native shell is not the root view controller")
                return
            }
            body(shell)
        }
    }

    // UIKit moves a snapshot of the entire conversation (including the native
    // composer and navigation bar). React paints the live list behind it.
    private var chatTarget: String?
    private var hasSwipePreview = true
    private var edgePan: UIScreenEdgePanGestureRecognizer?
    private var swipeID: String?
    private var cover: UIView?
    private var foreground: UIView?

    // Cover the old page, including both native bars, while WebKit commits
    // the next route. Only the outgoing view needs a snapshot.
    private var outgoingPage: UIView?

    @objc func capturePage(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            guard !UIAccessibility.isReduceMotionEnabled, self.swipeID == nil,
                  self.outgoingPage == nil, let host = self.presenter?.viewIfLoaded,
                  let parent = host.superview, let snapshot = host.snapshotView(afterScreenUpdates: false) else {
                call.resolve(["captured": false])
                return
            }
            snapshot.frame = host.frame
            parent.insertSubview(snapshot, aboveSubview: host)
            self.outgoingPage = snapshot
            call.resolve(["captured": true])
            // Never leave a cover over the app if the web process reloads.
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self, weak snapshot] in
                if self?.outgoingPage === snapshot {
                    snapshot?.removeFromSuperview()
                    self?.outgoingPage = nil
                }
            }
        }
    }

    @objc func revealPage(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            defer { call.resolve() }
            guard let snapshot = self.outgoingPage else { return }
            guard let host = self.presenter?.viewIfLoaded, let parent = host.superview,
                  host.transform.isIdentity, snapshot.superview === parent, snapshot.bounds.size == host.bounds.size else {
                snapshot.removeFromSuperview()
                self.outgoingPage = nil
                return
            }
            let push = call.getString("direction") == "push"
            let width = host.bounds.width
            if push { parent.insertSubview(snapshot, belowSubview: host) }
            // Separate two light pages only while they overlap.
            let shade = UIView(frame: host.frame)
            shade.backgroundColor = .black
            shade.alpha = push ? 0 : 0.075
            parent.insertSubview(shade, belowSubview: push ? host : snapshot)
            host.transform = CGAffineTransform(translationX: push ? width : -width * 0.24, y: 0)
            UIView.animate(withDuration: 0.29, delay: 0, options: .curveEaseOut) {
                host.transform = .identity
                shade.alpha = push ? 0.075 : 0
                snapshot.transform = CGAffineTransform(translationX: push ? -width * 0.24 : width, y: 0)
            } completion: { _ in
                shade.removeFromSuperview()
                snapshot.removeFromSuperview()
                self.outgoingPage = nil
            }
        }
    }

    @objc func setChatSwipeTarget(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let root = self.presenter, root.traitCollection.userInterfaceIdiom == .phone else {
                call.resolve()
                return
            }
            if self.edgePan == nil {
                let pan = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(self.panChat(_:)))
                pan.delegate = self
                pan.edges = .left
                root.view.addGestureRecognizer(pan)
                self.edgePan = pan
            }
            let target = call.getString("id")
            if self.chatTarget != target {
                self.clearSwipe()
                self.chatTarget = target
            }
            self.hasSwipePreview = call.getBool("preview") ?? true
            self.edgePan?.isEnabled = target != nil
            call.resolve()
        }
    }

    @objc func finishChatSwipe(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if self.swipeID == call.getString("gesture") { self.clearSwipe() }
            call.resolve()
        }
    }

    private func clearSwipe() {
        swipeID = nil
        cover?.removeFromSuperview()
        cover = nil
        foreground = nil
    }

    public func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard let pan = gestureRecognizer as? UIScreenEdgePanGestureRecognizer else { return true }
        let velocity = pan.velocity(in: pan.view)
        return chatTarget != nil && swipeID == nil && outgoingPage == nil && presenter?.presentedViewController == nil &&
            velocity.x > abs(velocity.y)
    }

    @objc private func panChat(_ pan: UIScreenEdgePanGestureRecognizer) {
        guard let host = pan.view, let target = chatTarget, host.bounds.width > 0 else { return }
        let width = host.bounds.width
        let distance = min(width, max(0, pan.translation(in: host).x))
        switch pan.state {
        case .began:
            guard swipeID == nil, presenter?.presentedViewController == nil else { return }
            let id = UUID().uuidString
            let shield = UIView(frame: host.bounds)
            shield.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            guard let snapshot = host.snapshotView(afterScreenUpdates: false) else { return }
            snapshot.frame = shield.bounds
            // The previous page is not there until the web goes back to it.
            // Its plain background stands in, not the page being left.
            if !hasSwipePreview {
                shield.backgroundColor = bridge?.webView?.underPageBackgroundColor ?? .systemBackground
            }
            shield.addSubview(snapshot)
            foreground = snapshot
            host.endEditing(true)
            host.addSubview(shield)
            cover = shield
            swipeID = id
            notifyListeners("chatSwipe", data: ["id": target, "gesture": id, "phase": "begin"])
        case .changed:
            foreground?.transform = CGAffineTransform(translationX: distance, y: 0)
        case .ended, .cancelled, .failed:
            guard let moving = foreground, let id = swipeID else { return }
            let velocity = pan.velocity(in: host).x
            let commit = pan.state == .ended && velocity > -250 &&
                (distance > width * 0.5 || (distance > 20 && velocity > 550))
            UIView.animate(withDuration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2,
                           delay: 0, options: [.curveEaseOut, .beginFromCurrentState]) {
                moving.transform = CGAffineTransform(translationX: commit ? width : 0, y: 0)
            } completion: { [weak self] _ in
                guard let self, self.swipeID == id else { return }
                self.notifyListeners("chatSwipe", data: ["id": target, "gesture": id, "phase": commit ? "commit" : "cancel"])
                // Recover even if WebKit reloads before acknowledging the gesture.
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                    if self?.swipeID == id { self?.clearSwipe() }
                }
            }
        default: break
        }
    }

    @objc func configure(_ call: CAPPluginCall) {
        let tabs = call.getArray("tabs", JSObject.self) ?? []
        var ids: [String] = []
        var titles: [String: String] = [:]
        var badges: [String: Int] = [:]
        for tab in tabs {
            if let id = tab["id"] as? String, let title = tab["title"] as? String {
                ids.append(id)
                titles[id] = title
                badges[id] = tab["badge"] as? Int ?? 0
            }
        }
        onMain(call) { [weak self] shell in
            shell.setTabs(ids)
            shell.setTitles(titles)
            shell.setBadges(badges)
            shell.onTabSelected = { id in
                self?.notifyListeners("tabSelected", data: ["tab": id])
            }
            shell.onTabBarInsetChanged = { inset in
                self?.notifyListeners("layout", data: ["tabBarInset": inset])
            }
            shell.onTopBarAction = { action in
                self?.notifyListeners("topBarAction", data: ["action": action])
            }
            shell.onTopBarHeightChanged = { height in
                self?.notifyListeners("topBarLayout", data: ["height": height])
            }
            if let self, let page = self.bridge?.webView { self.messageMenu.attach(to: page) }
            let inset: Bool
            if #available(iOS 26.0, *) { inset = true } else { inset = false }
            // `topBarLayout` only tells of changes, and a page loaded again has missed the last one.
            call.resolve(["tabBarInset": shell.tabBarInset, "topBarHeight": shell.reportedBarHeight,
                          "workbenchTabs": true, "nativeRootHeaders": true,
                          "features": ["insetSheets": inset, "liveAgentPicker": true,
                                       "navigationSearch": true, "shareText": true, "pageTransition": true,
                                       "floatingControls": true, "messageMenu": true]])
        }
    }

    @objc func selectTab(_ call: CAPPluginCall) {
        guard let tab = call.getString("tab") else {
            call.reject("tab is required")
            return
        }
        onMain(call) { shell in
            shell.select(tabId: tab)
            call.resolve()
        }
    }

    @objc func setTopBar(_ call: CAPPluginCall) {
        guard let mode = ShellChromeController.TopBarMode(rawValue: call.getString("mode") ?? "") else {
            call.reject("mode must be hidden | context | back | assistant | header")
            return
        }
        let title = call.getString("title") ?? "operon"
        let subtitle = call.getString("subtitle")
        let unread = call.getBool("unread") ?? false
        let interactive = call.getBool("interactive") ?? true
        let busy = call.getBool("busy") ?? false
        let header = call.getObject("header").flatMap(Self.parseHeader)
        if mode == .header && header == nil {
            call.reject("header mode needs a header")
            return
        }
        // `back`: buttons on the trailing edge (an open conversation's Session panel).
        let actions = Self.parseActions(call.getArray("actions") ?? [])
        onMain(call) { shell in
            shell.setTopBar(mode: mode, title: title, subtitle: subtitle, unread: unread, interactive: interactive, busy: busy, header: header, actions: actions)
            call.resolve()
        }
    }

    /// `{ leading: { kind: 'context', title, subtitle? } | { kind: 'segments', items: [{id, title}], selected },
    ///    menu?: { symbol, label, nodes }, actions: [{id, symbol, label}] }`
    private static func parseHeader(_ raw: JSObject) -> ShellChromeController.HeaderSpec? {
        guard let leadingRaw = raw["leading"] as? JSObject, let kind = leadingRaw["kind"] as? String else { return nil }
        let leading: ShellChromeController.HeaderSpec.Leading
        switch kind {
        case "title":
            leading = .title(leadingRaw["title"] as? String ?? "", subtitle: leadingRaw["subtitle"] as? String)
        case "context":
            leading = .context(title: leadingRaw["title"] as? String ?? "operon", subtitle: leadingRaw["subtitle"] as? String)
        case "search":
            leading = .search(placeholder: leadingRaw["placeholder"] as? String ?? "", query: leadingRaw["query"] as? String ?? "")
        case "segments":
            let items: [(id: String, title: String)] = (leadingRaw["items"] as? JSArray ?? []).compactMap { entry in
                guard let entry = entry as? JSObject, let id = entry["id"] as? String, let title = entry["title"] as? String else { return nil }
                return (id: id, title: title)
            }
            leading = .segments(items: items, selected: leadingRaw["selected"] as? String ?? "")
        default:
            return nil
        }
        var menu: ShellChromeController.HeaderSpec.Menu?
        if let menuRaw = raw["menu"] as? JSObject, let symbol = menuRaw["symbol"] as? String {
            menu = .init(
                symbol: symbol,
                label: menuRaw["label"] as? String ?? "",
                nodes: parseMenuNodes(menuRaw["nodes"] as? JSArray ?? [])
            )
        }
        var header = ShellChromeController.HeaderSpec(leading: leading, menu: menu, actions: parseActions(raw["actions"] as? JSArray ?? []))
        header.back = raw["back"] as? Bool ?? false
        header.bell = raw["bell"] as? Bool ?? true
        if let segRaw = raw["accessorySegments"] as? JSObject {
            let items: [ShellChromeController.HeaderSpec.Segment] = (segRaw["items"] as? JSArray ?? []).compactMap { entry in
                guard let entry = entry as? JSObject, let id = entry["id"] as? String, let title = entry["title"] as? String else { return nil }
                return .init(id: id, title: title, added: entry["added"] as? String, removed: entry["removed"] as? String)
            }
            if !items.isEmpty {
                header.accessorySegments = .init(items: items, selected: segRaw["selected"] as? String ?? "")
            }
        }
        if let footerRaw = raw["footer"] as? JSObject {
            let actions: [ShellChromeController.HeaderSpec.FooterAction] = (footerRaw["actions"] as? JSArray ?? []).compactMap { entry in
                guard let entry = entry as? JSObject, let id = entry["id"] as? String, let label = entry["label"] as? String else { return nil }
                return .init(
                    id: id,
                    label: label,
                    symbol: entry["symbol"] as? String,
                    badge: entry["badge"] as? String,
                    muted: entry["muted"] as? Bool ?? false
                )
            }
            if !actions.isEmpty {
                header.footer = .init(caption: footerRaw["caption"] as? String, actions: actions)
            }
        }
        return header
    }

    /// `[{ id, symbol, label }]`
    private static func parseActions(_ raw: JSArray) -> [ShellChromeController.HeaderSpec.Action] {
        raw.compactMap { entry in
            guard let entry = entry as? JSObject, let id = entry["id"] as? String, let symbol = entry["symbol"] as? String else { return nil }
            return .init(id: id, symbol: symbol, label: entry["label"] as? String ?? id)
        }
    }

    /// `[{ kind: 'item', id, title, selected } | { kind: 'group', id, title, inline, detail?, children }]`
    private static func parseMenuNodes(_ raw: JSArray) -> [ShellChromeController.HeaderSpec.MenuNode] {
        raw.compactMap { entry in
            guard let entry = entry as? JSObject, let id = entry["id"] as? String, let title = entry["title"] as? String else { return nil }
            if entry["kind"] as? String == "group" {
                return .group(
                    id: id,
                    title: title,
                    inline: entry["inline"] as? Bool ?? false,
                    detail: entry["detail"] as? String,
                    children: parseMenuNodes(entry["children"] as? JSArray ?? [])
                )
            }
            return .item(id: id, title: title, selected: entry["selected"] as? Bool ?? false)
        }
    }

    private func agentSheetState(_ call: CAPPluginCall) -> AgentSheetState {
        let title = call.getString("title") ?? "New chat"
        let emptyText = call.getString("emptyText") ?? "No agents available on this machine."
        let agents: [AgentSheetAgent] = (call.getArray("agents", JSObject.self) ?? []).compactMap { raw in
            guard let id = raw["id"] as? String, let label = raw["label"] as? String else { return nil }
            return AgentSheetAgent(id: id, label: label, logo: raw["logo"] as? String,
                                   enabled: raw["enabled"] as? Bool ?? false, loading: raw["loading"] as? Bool ?? false)
        }
        return AgentSheetState(title: title, emptyText: emptyText, agents: agents)
    }

    @objc func presentAgentSheet(_ call: CAPPluginCall) {
        let state = agentSheetState(call)
        DispatchQueue.main.async { [weak self] in
            guard let self, let presenter = self.presenter, presenter.presentedViewController == nil else {
                call.reject("Native shell is not available to present the picker")
                return
            }
            let model = AgentSheetModel(state)
            self.agentSheet = model
            AgentSheetView.present(
                from: presenter, model: model,
                onPick: { [weak self] id in self?.notifyListeners("agentPicked", data: ["id": id]) },
                onDismiss: { [weak self] in self?.notifyListeners("agentSheetDismissed", data: [:]) }
            )
            call.resolve()
        }
    }

    @objc func updateAgentSheet(_ call: CAPPluginCall) {
        let state = agentSheetState(call)
        DispatchQueue.main.async { [weak self] in
            self?.agentSheet?.state = state
            call.resolve()
        }
    }

    @objc func dismissAgentSheet(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.agentSheet?.dismisser.dismiss()
            call.resolve()
        }
    }

    /// List picker; resolves `{ id }` once the sheet is gone — the picked
    /// row's id, or null when it was dismissed without a pick.
    @objc func presentPickerSheet(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? ""
        let searchPlaceholder = call.getString("searchPlaceholder")
        let emptyText = call.getString("emptyText") ?? ""
        let selectedId = call.getString("selectedId")
        let items: [PickerSheetItem] = (call.getArray("items", JSObject.self) ?? []).compactMap { raw in
            guard let id = raw["id"] as? String, let label = raw["label"] as? String else { return nil }
            return PickerSheetItem(
                id: id, label: label,
                detail: raw["detail"] as? String,
                symbol: raw["symbol"] as? String,
                dot: raw["dot"] as? String,
                group: raw["group"] as? String,
                logo: raw["logo"] as? String,
                disabled: raw["disabled"] as? Bool ?? false
            )
        }
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.presenter else {
                call.reject("Native shell is not the root view controller")
                return
            }
            PickerSheetView.present(
                from: presenter, title: title, searchPlaceholder: searchPlaceholder, emptyText: emptyText,
                items: items, selectedId: selectedId
            ) { id in
                call.resolve(["id": id.map { $0 as Any } ?? NSNull()])
            }
        }
    }

    /// Read-only stats (context window, subscription quotas).
    @objc func presentInfoSheet(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? ""
        let caption = call.getString("caption")
        let sections: [InfoSheetSection] = (call.getArray("sections", JSObject.self) ?? []).map { raw in
            let rows: [InfoSheetSection.Row] = ((raw["rows"] as? JSArray) ?? []).compactMap { entry in
                guard let r = entry as? JSObject, let label = r["label"] as? String else { return nil }
                return .init(label: label, value: r["value"] as? String, detail: r["detail"] as? String,
                             color: r["color"] as? String, indent: r["indent"] as? Bool ?? false)
            }
            return InfoSheetSection(
                header: raw["header"] as? String,
                value: raw["value"] as? String,
                progress: raw["progress"] as? Double,
                tone: InfoSheetSection.Tone(rawValue: raw["tone"] as? String ?? "") ?? .normal,
                barTone: (raw["barTone"] as? String).flatMap(InfoSheetSection.BarTone.init(rawValue:)),
                footer: raw["footer"] as? String,
                rows: rows
            )
        }
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.presenter else {
                call.reject("Native shell is not the root view controller")
                return
            }
            InfoSheetView.present(from: presenter, title: title, caption: caption, sections: sections, onDismiss: {})
            call.resolve()
        }
    }

    private func inboxState(from obj: JSObject?) -> InboxSheetState {
        let items: [InboxSheetItem] = ((obj?["items"] as? JSArray) ?? []).compactMap { entry in
            guard let r = entry as? JSObject, let id = r["id"] as? Int, let title = r["title"] as? String else { return nil }
            return InboxSheetItem(
                id: id, title: title, body: r["body"] as? String, time: r["time"] as? String ?? "",
                symbol: r["symbol"] as? String ?? "message", action: r["action"] as? Bool ?? false,
                unread: r["unread"] as? Bool ?? false,
                dismissible: r["dismissible"] as? Bool ?? true
            )
        }
        return InboxSheetState(
            filter: obj?["filter"] as? String ?? "all", items: items,
            loading: obj?["loading"] as? Bool ?? false, loadingMore: obj?["loadingMore"] as? Bool ?? false,
            hasMore: obj?["hasMore"] as? Bool ?? false, unreadCount: obj?["unreadCount"] as? Int ?? 0
        )
    }

    /// Live inbox. Controls come back as `inboxAction { action, id?, filter? }`,
    /// JS keeps it current with `updateInboxSheet`; `inboxSheetDismissed` ends it.
    @objc func presentInboxSheet(_ call: CAPPluginCall) {
        let labelsObj = call.getObject("labels") ?? [:]
        let filters: [(id: String, label: String)] = ((labelsObj["filters"] as? JSArray) ?? []).compactMap { entry in
            guard let f = entry as? JSObject, let id = f["id"] as? String, let label = f["label"] as? String else { return nil }
            return (id: id, label: label)
        }
        let labels = InboxSheetLabels(
            title: labelsObj["title"] as? String ?? "Inbox",
            filters: filters,
            markAllRead: labelsObj["markAllRead"] as? String ?? "Mark all read",
            empty: labelsObj["empty"] as? String ?? "You're all caught up",
            loading: labelsObj["loading"] as? String ?? "Loading…",
            loadMore: labelsObj["loadMore"] as? String ?? "Load more"
        )
        let state = inboxState(from: call.getObject("state"))
        DispatchQueue.main.async { [weak self] in
            guard let self, let presenter = self.presenter else {
                call.reject("Native shell is not the root view controller")
                return
            }
            let (model, dismisser) = InboxSheetView.present(
                from: presenter, labels: labels, state: state,
                onAction: { [weak self] action, arg in
                    var data: [String: Any] = ["action": action]
                    if let arg {
                        if action == "filter" { data["filter"] = arg } else if let id = Int(arg) { data["id"] = id }
                    }
                    self?.notifyListeners("inboxAction", data: data)
                },
                onDismiss: { [weak self] in
                    self?.inboxModel = nil
                    self?.inboxDismisser = nil
                    self?.notifyListeners("inboxSheetDismissed", data: [:])
                }
            )
            self.inboxModel = model
            self.inboxDismisser = dismisser
            call.resolve()
        }
    }

    @objc func updateInboxSheet(_ call: CAPPluginCall) {
        let state = inboxState(from: call.getObject("state"))
        DispatchQueue.main.async { [weak self] in
            self?.inboxModel?.state = state
            call.resolve()
        }
    }

    @objc func dismissInboxSheet(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            self?.inboxDismisser?.dismiss()
            call.resolve()
        }
    }

    /// System alert with one text field. Resolves `{ value }`, or `{ value: null }` on cancel.
    @objc func promptText(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? ""
        let message = call.getString("message")
        let placeholder = call.getString("placeholder") ?? ""
        let confirmLabel = call.getString("confirmLabel") ?? "OK"
        let cancelLabel = call.getString("cancelLabel") ?? "Cancel"
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.presenter else {
                call.reject("Native shell is not the root view controller")
                return
            }
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            alert.addTextField { field in
                field.placeholder = placeholder
                field.autocapitalizationType = .none
                field.autocorrectionType = .no
            }
            alert.addAction(UIAlertAction(title: cancelLabel, style: .cancel) { _ in
                call.resolve(["value": NSNull()])
            })
            alert.addAction(UIAlertAction(title: confirmLabel, style: .default) { _ in
                let value = alert.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                call.resolve(["value": value.isEmpty ? NSNull() : value])
            })
            presenter.present(alert, animated: true)
        }
    }

    @objc func shareText(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty else {
            call.reject("No message to share")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.presenter, presenter.presentedViewController == nil else {
                call.reject("Share sheet unavailable")
                return
            }
            let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            if let popover = sheet.popoverPresentationController, let view = self?.bridge?.webView {
                let x = CGFloat(min(1, max(0, call.getDouble("x") ?? 0.5))) * view.bounds.width
                let y = CGFloat(min(1, max(0, call.getDouble("y") ?? 0.5))) * view.bounds.height
                popover.sourceView = view
                popover.sourceRect = CGRect(x: x - 10, y: y - 10, width: 20, height: 20)
            }
            sheet.completionWithItemsHandler = { _, _, _, error in
                if let error { call.reject(error.localizedDescription) }
                else { call.resolve() }
            }
            presenter.present(sheet, animated: true)
        }
    }

    /// The finger is on a message of the page; resolves with the action picked
    /// from its menu, or null when none was. See `MessageMenuController`.
    @objc func armMessageMenu(_ call: CAPPluginCall) {
        let rect = CGRect(x: call.getDouble("x") ?? 0, y: call.getDouble("y") ?? 0,
                          width: call.getDouble("width") ?? 0, height: call.getDouble("height") ?? 0)
        let radius = CGFloat(call.getDouble("radius") ?? 0)
        let items: [MessageMenuController.Item] = (call.getArray("items", JSObject.self) ?? []).compactMap { raw in
            guard let id = raw["id"] as? String, let title = raw["title"] as? String else { return nil }
            return .init(id: id, title: title, symbol: raw["symbol"] as? String)
        }
        DispatchQueue.main.async { [self] in
            messageMenu.arm(.init(rect: rect, radius: radius, items: items) { id in
                call.resolve(["id": id ?? NSNull()])
            })
        }
    }

    @objc func disarmMessageMenu(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [self] in
            messageMenu.disarm()
            call.resolve()
        }
    }

    /// WebKit only lets a page write the clipboard from a tap of its own, and a
    /// pick in the message menu is not one.
    @objc func copyText(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("text is required")
            return
        }
        DispatchQueue.main.async {
            UIPasteboard.general.string = text
            call.resolve()
        }
    }

    /// Light / dark for every native surface, following the app's own theme
    /// rather than the OS. `system: true` (app theme set to "System") drops
    /// the override instead, so the OS keeps driving it.
    @objc func setAppearance(_ call: CAPPluginCall) {
        let dark = call.getBool("dark") ?? false
        let system = call.getBool("system") ?? false
        DispatchQueue.main.async { [weak self] in
            guard let root = self?.bridge?.viewController?.parent as? ShellRootController else {
                call.reject("Native shell is not the root view controller")
                return
            }
            root.setAppearance(dark: dark, followSystem: system)
            call.resolve()
        }
    }

    /// Project → workspace picker as a system sheet. Resolves when the sheet
    /// is up; the pick arrives as `contextPicked { projectId, workspaceId?, specId? }`
    /// and every dismissal (pick or swipe) as `contextSheetDismissed`.
    @objc func presentContextSheet(_ call: CAPPluginCall) {
        let title = call.getString("title") ?? "Switch project"
        let emptyText = call.getString("emptyText") ?? "No projects yet."
        let activeNodeId = call.getString("activeNodeId")
        let activeProjectId = call.getInt("activeProjectId")
        let activeWorkspaceId = call.getInt("activeWorkspaceId")
        let activeSpecId = call.getInt("activeSpecId")
        let projects: [ContextSheetProject] = (call.getArray("projects", JSObject.self) ?? []).compactMap { raw in
            guard let id = raw["id"] as? Int, let name = raw["name"] as? String else { return nil }
            let workspaces: [ContextSheetProject.Workspace] = ((raw["workspaces"] as? JSArray) ?? []).compactMap { entry in
                guard let ws = entry as? JSObject, let wid = ws["id"] as? Int, let wname = ws["name"] as? String else { return nil }
                return .init(id: wid, name: wname)
            }
            let specs: [ContextSheetProject.Spec] = ((raw["specs"] as? JSArray) ?? []).compactMap { entry in
                guard let spec = entry as? JSObject,
                      let sid = spec["id"] as? Int, let name = spec["name"] as? String else { return nil }
                return .init(id: sid, name: name)
            }
            return ContextSheetProject(
                id: id, name: name, workspaces: workspaces, specs: specs,
                nodeId: raw["nodeId"] as? String, machine: raw["machine"] as? String
            )
        }
        DispatchQueue.main.async { [weak self] in
            guard let presenter = self?.bridge?.viewController?.parent else {
                call.reject("Native shell is not the root view controller")
                return
            }
            ContextSheetView.present(
                from: presenter,
                title: title,
                emptyText: emptyText,
                projects: projects,
                activeNodeId: activeNodeId,
                activeProjectId: activeProjectId,
                activeWorkspaceId: activeWorkspaceId,
                activeSpecId: activeSpecId,
                onPick: { projectId, workspaceId, specId, nodeId in
                    var data: [String: Any] = ["projectId": projectId]
                    if let workspaceId { data["workspaceId"] = workspaceId }
                    if let specId { data["specId"] = specId }
                    if let nodeId { data["nodeId"] = nodeId }
                    self?.notifyListeners("contextPicked", data: data)
                },
                onDismiss: {
                    self?.notifyListeners("contextSheetDismissed", data: [:])
                }
            )
            call.resolve()
        }
    }

    @objc func setTabBarVisible(_ call: CAPPluginCall) {
        let visible = call.getBool("visible") ?? true
        onMain(call) { shell in
            shell.setTabBarHidden(!visible)
            call.resolve()
        }
    }
}
