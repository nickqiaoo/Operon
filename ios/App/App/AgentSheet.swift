import SwiftUI
import UIKit

/// "New chat" agent picker as a system sheet: one card, one row per agent
/// with its logo. Same layout language as `ContextSheetView`.
///
/// Logos are the `ProviderLogos` imagesets in the asset catalog — the same
/// logos the web ships, named by `providerLogoName` on the JS side. Black marks
/// are template images that take the label color; colored ones come from
/// scripts/generate-provider-logos.ts.
struct AgentSheetAgent: Identifiable {
    let id: String
    let label: String
    /// Imageset name; nil or unknown draws a neutral placeholder tile.
    let logo: String?
    let enabled: Bool
    let loading: Bool
}

struct AgentSheetState {
    let title: String
    let emptyText: String
    let agents: [AgentSheetAgent]

    var height: CGFloat {
        NativeSheet.titleHeight + (agents.isEmpty ? 76 : CGFloat(agents.count) * 50)
    }
}

/// The catalog and the local agent's models may finish loading independently.
final class AgentSheetModel: ObservableObject {
    let dismisser = SheetDismisser()
    @Published var state: AgentSheetState {
        didSet {
            if oldValue.height != state.height {
                NativeSheet.resize(dismisser, contentHeight: state.height)
            }
        }
    }

    init(_ state: AgentSheetState) { self.state = state }
}

struct AgentSheetView: View {
    @ObservedObject var model: AgentSheetModel
    let onPick: (String) -> Void

    var body: some View {
        let agents = model.state.agents
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(model.state.title)
                    .font(.title3.weight(.semibold))
                    .padding(.horizontal, 4)
                    .padding(.top, 4)

                if agents.isEmpty {
                    Text(model.state.emptyText)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                            if index > 0 { Divider().padding(.leading, 54) }
                            Button { onPick(agent.id) } label: {
                                HStack(spacing: 12) {
                                    logo(agent.logo)
                                    Text(agent.label)
                                        .font(.body)
                                        .foregroundStyle(.primary)
                                        .lineLimit(1)
                                    Spacer(minLength: 0)
                                    if agent.loading { ProgressView().controlSize(.small) }
                                }
                                .padding(.horizontal, 14)
                                .padding(.vertical, 11)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(RowButtonStyle())
                            .disabled(!agent.enabled)
                            .opacity(agent.enabled ? 1 : 0.45)
                        }
                    }
                    .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 16)
        }
        .background(Color(.systemGroupedBackground))
    }

    @ViewBuilder
    private func logo(_ name: String?) -> some View {
        if let name, let image = UIImage(named: name) {
            Image(uiImage: image)
                .resizable()
                .scaledToFit()
                .frame(width: 18, height: 18)
                .foregroundStyle(.primary)
                .frame(width: 28, height: 28)
                .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        } else {
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(.tertiarySystemFill))
                .frame(width: 28, height: 28)
        }
    }
}

extension AgentSheetView {
    static func present(
        from presenter: UIViewController,
        model: AgentSheetModel,
        onPick: @escaping (String) -> Void,
        onDismiss: @escaping () -> Void
    ) {
        let view = AgentSheetView(model: model) { id in
            onPick(id)
            model.dismisser.dismiss()
        }
        NativeSheet.present(from: presenter, content: view, contentHeight: model.state.height, dismisser: model.dismisser, onDismiss: onDismiss)
    }
}
