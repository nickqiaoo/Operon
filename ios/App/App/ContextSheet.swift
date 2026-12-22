import SwiftUI
import UIKit

/// The project → workspace picker as a system sheet (`UISheetPresentationController`,
/// sized to its content, grabber; a floating glass card on iOS 26).
/// Spec rows select a context; conversations appear on the Chats page.
///
/// Data comes in over the plugin (`presentContextSheet`), the pick goes back
/// as a `contextPicked` event. See `src/lib/native.ts`.
struct ContextSheetProject: Identifiable {
    struct Workspace: Identifiable {
        let id: Int
        let name: String
    }
    let id: Int
    let name: String
    struct Spec: Identifiable {
        let id: Int
        let name: String
    }
    let workspaces: [Workspace]
    let specs: [Spec]
    /// Another machine of the account the project is on (nil: this one).
    let nodeId: String?
    /// Set on every project once the account has other machines: the sheet
    /// groups projects under it, in the order they arrive.
    let machine: String?
}

/// Consecutive projects of one machine, under its name (nil: not grouped).
struct ContextSheetMachineGroup: Identifiable {
    let id: Int
    let machine: String?
    let projects: [ContextSheetProject]

    static func group(_ projects: [ContextSheetProject]) -> [ContextSheetMachineGroup] {
        var groups: [ContextSheetMachineGroup] = []
        var current: [ContextSheetProject] = []
        func flush() {
            guard let first = current.first else { return }
            groups.append(.init(id: groups.count, machine: first.machine, projects: current))
            current = []
        }
        for project in projects {
            if let last = current.last, last.nodeId != project.nodeId || last.machine != project.machine { flush() }
            current.append(project)
        }
        flush()
        return groups
    }
}

/// `--color-brand` from globals.css (light / dark).
let brandUIColor = UIColor { trait in
    trait.userInterfaceStyle == .dark
        ? UIColor(red: 0x8B / 255, green: 0x7D / 255, blue: 0xF0 / 255, alpha: 1)
        : UIColor(red: 0x63 / 255, green: 0x58 / 255, blue: 0xDC / 255, alpha: 1)
}
let brand = Color(brandUIColor)

struct ContextSheetView: View {
    let title: String
    let emptyText: String
    let projects: [ContextSheetProject]
    let activeNodeId: String?
    let activeProjectId: Int?
    let activeWorkspaceId: Int?
    let activeSpecId: Int?
    /// `(projectId, workspaceId, specId, nodeId)`; selecting a Spec opens its Chats list.
    let onPick: (Int, Int?, Int?, String?) -> Void

    private var groups: [ContextSheetMachineGroup] { ContextSheetMachineGroup.group(projects) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .padding(.horizontal, 4)
                    .padding(.top, 4)

                if projects.isEmpty {
                    Text(emptyText)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                } else {
                    ForEach(groups) { group in
                        if let machine = group.machine {
                            machineHeader(machine)
                                .padding(.top, group.id == 0 ? 0 : 8)
                        }
                        ForEach(group.projects) { project in
                            projectCard(project)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 16)
        }
        .background(Color(.systemGroupedBackground))
    }

    /// A machine's name over its projects: quiet, it groups projects rather than being one.
    private func machineHeader(_ name: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "desktopcomputer")
                .font(.system(size: 12, weight: .regular))
            Text(name)
                .font(.footnote.weight(.medium))
                .lineLimit(1)
        }
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
    }

    private func projectCard(_ project: ContextSheetProject) -> some View {
        let here = project.nodeId == activeNodeId
        return VStack(spacing: 0) {
            Button {
                onPick(project.id, project.workspaces.first?.id, nil, project.nodeId)
            } label: {
                HStack(spacing: 12) {
                    // Monochrome like every other icon in the app: brand colour
                    // on each project made the switcher the loudest thing on screen.
                    Image(systemName: "folder")
                        .font(.system(size: 15, weight: .regular))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                    Text(project.name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if here, activeSpecId == nil, project.workspaces.isEmpty, project.id == activeProjectId {
                        check
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .contentShape(Rectangle())
            }
            .buttonStyle(RowButtonStyle())

            ForEach(project.workspaces) { workspace in
                let active = here && activeSpecId == nil && workspace.id == activeWorkspaceId
                Divider().padding(.leading, 54)
                Button {
                    onPick(project.id, workspace.id, nil, project.nodeId)
                } label: {
                    HStack(spacing: 10) {
                        subRowIcon(Image(systemName: "arrow.triangle.branch").font(.system(size: 14)))
                        Text(workspace.name)
                            .font(.body)
                            .foregroundStyle(active ? Color.primary : Color.secondary)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        if active { check }
                    }
                    .padding(.leading, 54)
                    .padding(.trailing, 14)
                    .padding(.vertical, 11)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle())
            }
            ForEach(project.specs) { spec in
                Divider().padding(.leading, 54)
                Button {
                    onPick(project.id, nil, spec.id, project.nodeId)
                } label: {
                    HStack(spacing: 10) {
                        // The app's own Spec glyph (src/components/icons/SpecIcon.tsx),
                        // not a generic document: a Spec is a plan, not a file.
                        subRowIcon(Image("SpecIcon").resizable().scaledToFit().frame(width: 16, height: 16))
                        Text(spec.name)
                            .foregroundStyle(.primary)
                            .lineLimit(2)
                        Spacer(minLength: 0)
                        if activeSpecId == spec.id { check }
                    }
                    .padding(.leading, 54)
                    .padding(.trailing, 14)
                    .padding(.vertical, 11)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle())
                .accessibilityAddTraits(activeSpecId == spec.id ? .isSelected : [])
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    /// Workspaces and Specs sit one level under the project, under its name:
    /// one icon column, so their text starts at the same place.
    private func subRowIcon<Icon: View>(_ icon: Icon) -> some View {
        icon
            .foregroundStyle(.secondary)
            .frame(width: 18, height: 18)
    }

    private var check: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(.secondary)
    }
}

/// Press feedback like a table row: a quiet fill, no link tint.
struct RowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? Color(.systemFill) : Color.clear)
    }
}

extension ContextSheetView {
    /// Present from `presenter`, sized to the content. `onDismiss` fires
    /// whether the user picked or swiped it away.
    static func present(
        from presenter: UIViewController,
        title: String,
        emptyText: String,
        projects: [ContextSheetProject],
        activeNodeId: String?,
        activeProjectId: Int?,
        activeWorkspaceId: Int?,
        activeSpecId: Int?,
        onPick: @escaping (Int, Int?, Int?, String?) -> Void,
        onDismiss: @escaping () -> Void
    ) {
        let dismisser = SheetDismisser()
        let view = ContextSheetView(
            title: title,
            emptyText: emptyText,
            projects: projects,
            activeNodeId: activeNodeId,
            activeProjectId: activeProjectId,
            activeWorkspaceId: activeWorkspaceId,
            activeSpecId: activeSpecId,
            onPick: { projectId, workspaceId, specId, nodeId in
                onPick(projectId, workspaceId, specId, nodeId)
                dismisser.dismiss()
            }
        )
        // Title + per-project card (row + workspaces), plus paddings, plus a
        // header line (and the gap above it) per machine when grouped.
        let rows = projects.reduce(0) { $0 + 1 + $1.workspaces.count + $1.specs.count }
        let machineHeaders = ContextSheetMachineGroup.group(projects).filter { $0.machine != nil }.count
        let height = NativeSheet.titleHeight + CGFloat(rows) * NativeSheet.rowHeight
            + CGFloat(max(projects.count + machineHeaders - 1, 0)) * 12
            + CGFloat(machineHeaders) * 18 + CGFloat(max(machineHeaders - 1, 0)) * 8
            + (projects.isEmpty ? 76 : 0)
        NativeSheet.present(from: presenter, content: view, contentHeight: height, dismisser: dismisser, onDismiss: onDismiss)
    }
}

/// Lets SwiftUI content close the sheet it lives in.
final class SheetDismisser {
    weak var host: UIViewController?
    func dismiss() { host?.dismiss(animated: true) }
}

/// Shared presentation for the native bottom sheets: grouped-grey ground,
/// sized to the content (custom detent on iOS 16+, capped at 60% of the
/// screen; iOS 15 falls back to the medium detent), expandable to full.
enum NativeSheet {
    /// Title block: top padding + title + gap.
    static let titleHeight: CGFloat = 20 + 30 + 12
    /// One card row (label + vertical padding).
    static let rowHeight: CGFloat = 44
    /// Bottom padding + a little slack.
    private static let footer: CGFloat = 16 + 8

    @available(iOS 16.0, *)
    private static func fittedDetent(_ height: CGFloat) -> UISheetPresentationController.Detent {
        // UIKit adds the bottom safe area to a custom detent.
        .custom(identifier: .init("content")) { context in
            min(height + footer, context.maximumDetentValue * 0.6)
        }
    }

    /// A user who already expanded the sheet stays at .large when rows arrive.
    static func resize(_ dismisser: SheetDismisser, contentHeight: CGFloat) {
        guard #available(iOS 16.0, *), let sheet = dismisser.host?.sheetPresentationController else { return }
        sheet.animateChanges {
            sheet.detents = [fittedDetent(contentHeight), .large()]
        }
    }

    static func present<Content: View>(
        from presenter: UIViewController,
        content: Content,
        contentHeight: CGFloat,
        dismisser: SheetDismisser,
        onDismiss: @escaping () -> Void
    ) {
        let host = SheetHostingController(rootView: AnyView(content))
        host.onDidDismiss = onDismiss
        host.view.backgroundColor = .systemGroupedBackground
        dismisser.host = host
        if let sheet = host.sheetPresentationController {
            if #available(iOS 16.0, *) {
                sheet.detents = [fittedDetent(contentHeight), .large()]
            } else {
                sheet.detents = [.medium(), .large()]
            }
            sheet.prefersGrabberVisible = true
            sheet.prefersScrollingExpandsWhenScrolledToEdge = true
        }
        presenter.present(host, animated: true)
    }
}

/// Reports every way the sheet can go away (pick, swipe, tap outside) once.
private final class SheetHostingController: UIHostingController<AnyView> {
    var onDidDismiss: (() -> Void)?

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed || presentingViewController == nil {
            onDidDismiss?()
            onDidDismiss = nil
        }
    }
}
