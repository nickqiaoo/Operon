import SwiftUI
import UIKit

/// The one native list picker (`presentPickerSheet`): a title, an optional
/// search field, then the rows on rounded cards — one card per group (the
/// group's logo + name as its first row) or a single card when nothing is
/// grouped. Each row is an optional leading glyph or colour dot, a label, an
/// optional muted detail line, and a check on the selected one.
///
/// Used by every web picker that is just a list (model, permission mode,
/// commit source…), so they all get the system sheet's drag, detents and
/// spring instead of the web `MobileSheet`'s. Mirrors `PickerSheet.kt`.
struct PickerSheetItem: Identifiable {
    let id: String
    let label: String
    let detail: String?
    /// An asset name or SF Symbol.
    let symbol: String?
    /// `#rrggbb`, drawn as a dot in the glyph's place.
    let dot: String?
    let group: String?
    /// Imageset name in `ProviderLogos`, for the group's header row.
    let logo: String?
    let disabled: Bool
}

struct PickerSheetView: View {
    let title: String
    let searchPlaceholder: String?
    let emptyText: String
    let items: [PickerSheetItem]
    let selectedId: String?
    let onPick: (String) -> Void

    @State private var query = ""

    private struct Group: Identifiable {
        let id: Int
        let name: String?
        let logo: String?
        let items: [PickerSheetItem]
    }

    /// Consecutive rows of one group share a card, in the order they arrive.
    private var groups: [Group] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let filtered = q.isEmpty ? items : items.filter {
            $0.label.lowercased().contains(q) || $0.id.lowercased().contains(q)
                || ($0.detail?.lowercased().contains(q) ?? false)
        }
        var result: [Group] = []
        var current: [PickerSheetItem] = []
        func flush() {
            guard let first = current.first else { return }
            result.append(Group(id: result.count, name: first.group, logo: first.logo, items: current))
            current = []
        }
        for item in filtered {
            if let last = current.last, last.group != item.group { flush() }
            current.append(item)
        }
        flush()
        return result
    }

    /// Whether rows reserve a leading slot (glyph, dot, or the header's logo above them).
    private func hasLeading(_ group: Group) -> Bool {
        group.logo != nil || group.items.contains { $0.symbol != nil || $0.dot != nil }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(title)
                    .font(.title3.weight(.semibold))
                    .padding(.horizontal, 4)
                    .padding(.top, 4)

                if let searchPlaceholder {
                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .foregroundStyle(.secondary)
                        TextField(searchPlaceholder, text: $query)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(Color(.tertiarySystemFill), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                }

                let groups = self.groups
                if groups.isEmpty {
                    Text(emptyText)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 28)
                } else {
                    ForEach(groups) { group in
                        card(group)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 16)
        }
        .background(Color(.systemGroupedBackground))
    }

    private func card(_ group: Group) -> some View {
        let leading = hasLeading(group)
        return VStack(spacing: 0) {
            if let name = group.name {
                // The header is a label, not a target: picking a provider is
                // not a thing the user can do here.
                HStack(spacing: 12) {
                    if group.logo != nil { ProviderLogoTile(name: group.logo) }
                    Text(name)
                        .font(.body.weight(.semibold))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
            }
            ForEach(Array(group.items.enumerated()), id: \.element.id) { index, item in
                if group.name != nil || index > 0 {
                    Divider().padding(.leading, leading ? 54 : 14)
                }
                row(item, leading: leading)
            }
        }
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private func row(_ item: PickerSheetItem, leading: Bool) -> some View {
        let active = item.id == selectedId
        return Button { onPick(item.id) } label: {
            HStack(alignment: item.detail == nil ? .center : .top, spacing: 12) {
                if leading {
                    glyph(item)
                        .frame(width: 28, height: item.detail == nil ? 22 : 20)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.label)
                        .font(.body)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if let detail = item.detail {
                        Text(detail)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                }
                Spacer(minLength: 0)
                if active {
                    Image(systemName: "checkmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(brand)
                        .frame(height: item.detail == nil ? 22 : 20)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 11)
            .contentShape(Rectangle())
            .opacity(item.disabled ? 0.45 : 1)
        }
        .buttonStyle(RowButtonStyle())
        .disabled(item.disabled)
    }

    @ViewBuilder
    private func glyph(_ item: PickerSheetItem) -> some View {
        if let hex = item.dot, let color = Color(hex: hex) {
            Circle().fill(color).frame(width: 8, height: 8)
        } else if let symbol = item.symbol {
            let image = UIImage(named: symbol).map(Image.init(uiImage:)) ?? Image(systemName: symbol)
            image
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: 17, height: 17)
                .foregroundStyle(.secondary)
        } else {
            Color.clear
        }
    }
}

/// A provider logo on a quiet tile; a blank tile when the name is unknown.
struct ProviderLogoTile: View {
    let name: String?

    var body: some View {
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

extension PickerSheetView {
    /// `onResult` fires exactly once: the picked id, or nil when the sheet
    /// went away without a pick (swipe, tap outside).
    static func present(
        from presenter: UIViewController,
        title: String,
        searchPlaceholder: String?,
        emptyText: String,
        items: [PickerSheetItem],
        selectedId: String?,
        onResult: @escaping (String?) -> Void
    ) {
        let dismisser = SheetDismisser()
        var picked: String?
        let view = PickerSheetView(
            title: title, searchPlaceholder: searchPlaceholder, emptyText: emptyText,
            items: items, selectedId: selectedId
        ) { id in
            picked = id
            dismisser.dismiss()
        }
        // Estimate for the fitted detent: title, search, group headers, rows
        // (taller with a detail line), the gaps between cards.
        var groupCount = 0
        var headers = 0
        var previous: String?? = .none
        for item in items {
            if case .some(let group) = previous, group == item.group { continue }
            previous = .some(item.group)
            groupCount += 1
            if item.group != nil { headers += 1 }
        }
        let rows = items.reduce(CGFloat(0)) { $0 + ($1.detail == nil ? NativeSheet.rowHeight : 62) }
        let height = NativeSheet.titleHeight + (searchPlaceholder == nil ? 0 : 40 + 12) + rows
            + CGFloat(headers) * NativeSheet.rowHeight + CGFloat(max(groupCount - 1, 0)) * 12
            + (items.isEmpty ? 76 : 0)
        NativeSheet.present(from: presenter, content: view, contentHeight: height, dismisser: dismisser) {
            onResult(picked)
        }
    }
}
