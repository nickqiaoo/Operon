package com.operon.app.shell

import android.content.Context
import android.graphics.drawable.GradientDrawable
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.widget.NestedScrollView
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.operon.app.R
import com.operon.app.shell.SheetUi.color
import com.operon.app.shell.SheetUi.dp

/**
 * The one native list picker (ios/App/App/PickerSheet.swift): a title, an
 * optional search field, then the rows on rounded cards — one card per group
 * (the group's logo and name as its first row) or a single card when nothing
 * is grouped. A row is an optional leading glyph or colour dot, a label, an
 * optional muted detail line, and a check on the selected one.
 *
 * Filtering happens here rather than over the bridge: the full list arrives
 * once with the sheet, and typing must not cost a round trip through JS.
 */
object PickerSheet {

    data class Item(
        val id: String,
        val label: String,
        val detail: String?,
        /** SF Symbol / iOS asset name; mapped to the lucide drawables below. */
        val symbol: String?,
        /** `#rrggbb`, drawn as a dot in the glyph's place. */
        val dot: String?,
        val group: String?,
        val logo: String?,
        val disabled: Boolean,
    )

    /**
     * [onResult] fires exactly once: the picked id, or null when the sheet
     * went away without a pick.
     */
    fun present(
        context: Context,
        title: String,
        searchPlaceholder: String?,
        emptyText: String,
        items: List<Item>,
        selectedId: String?,
        onResult: (String?) -> Unit,
    ): BottomSheetDialog {
        var dialog: BottomSheetDialog? = null
        var picked: String? = null

        val results = LinearLayout(context).apply { orientation = LinearLayout.VERTICAL }

        fun render(query: String) {
            results.removeAllViews()
            val groups = groupsFor(items, query)
            if (groups.isEmpty()) {
                results.addView(SheetUi.emptyText(context, emptyText))
                return
            }
            groups.forEachIndexed { index, group ->
                if (index > 0) results.addView(SheetUi.spacer(context))
                results.addView(
                    groupCard(context, group, selectedId) { id ->
                        picked = id
                        dialog?.dismiss()
                    },
                    SheetUi.matchWidth(),
                )
            }
        }

        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(context.dp(16), context.dp(4), context.dp(16), context.dp(16))
            addView(SheetUi.title(context, title), SheetUi.matchWidth())
            if (searchPlaceholder != null) {
                addView(searchField(context, searchPlaceholder) { render(it) }, SheetUi.matchWidth())
                addView(SheetUi.spacer(context))
            }
            addView(results, SheetUi.matchWidth())
        }

        render("")

        val body = NestedScrollView(context).apply {
            isFillViewport = true
            addView(
                column,
                ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT),
            )
        }

        return SheetUi.present(context, body, onDismiss = { onResult(picked) }).also { dialog = it }
    }

    private data class Group(val name: String?, val logo: String?, val items: List<Item>)

    /** Consecutive rows of one group share a card, in the order they arrive. */
    private fun groupsFor(items: List<Item>, query: String): List<Group> {
        val q = query.trim().lowercase()
        val filtered = if (q.isEmpty()) {
            items
        } else {
            items.filter {
                it.label.lowercase().contains(q) || it.id.lowercase().contains(q) ||
                    it.detail?.lowercase()?.contains(q) == true
            }
        }
        val groups = mutableListOf<Group>()
        var current = mutableListOf<Item>()
        fun flush() {
            val first = current.firstOrNull() ?: return
            groups.add(Group(first.group, first.logo, current))
            current = mutableListOf()
        }
        filtered.forEach { item ->
            if (current.isNotEmpty() && current.last().group != item.group) flush()
            current.add(item)
        }
        flush()
        return groups
    }

    private fun searchField(context: Context, placeholder: String, onQuery: (String) -> Unit): LinearLayout =
        LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(context.dp(12), context.dp(2), context.dp(12), context.dp(2))
            background = GradientDrawable().apply {
                cornerRadius = context.dp(10).toFloat()
                setColor(context.color(R.attr.operonTile))
            }
            addView(SheetUi.icon(context, R.drawable.ic_search, 16, R.attr.operonMutedForeground))
            addView(
                EditText(context).apply {
                    hint = placeholder
                    setHintTextColor(context.color(R.attr.operonMutedForeground))
                    setTextColor(context.color(R.attr.operonForeground))
                    setTextSize(android.util.TypedValue.COMPLEX_UNIT_SP, 15f)
                    background = null
                    maxLines = 1
                    inputType = android.text.InputType.TYPE_CLASS_TEXT or
                        android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
                    layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                        weight = 1f
                        marginStart = context.dp(8)
                    }
                    addTextChangedListener(object : TextWatcher {
                        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
                        override fun afterTextChanged(s: Editable?) = onQuery(s?.toString().orEmpty())
                    })
                },
            )
        }

    private fun groupCard(
        context: Context,
        group: Group,
        selectedId: String?,
        onPick: (String) -> Unit,
    ): LinearLayout = SheetUi.card(context) {
        val leading = group.logo != null || group.items.any { it.symbol != null || it.dot != null }
        if (group.name != null) {
            // The header is a label, not a target: picking a provider is not
            // a thing the user can do here.
            addView(
                SheetUi.row(context) {
                    if (group.logo != null) addView(SheetUi.logoTile(context, group.logo))
                    addView(
                        SheetUi.label(context, group.name, bold = true).apply {
                            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                                weight = 1f
                                if (group.logo != null) marginStart = context.dp(12)
                            }
                        },
                    )
                },
                SheetUi.matchWidth(),
            )
        }

        group.items.forEachIndexed { index, item ->
            if (group.name != null || index > 0) addView(SheetUi.divider(context, if (leading) 54 else 14))
            addView(itemRow(context, item, item.id == selectedId, leading, onPick), SheetUi.matchWidth())
        }
    }

    private fun itemRow(
        context: Context,
        item: Item,
        active: Boolean,
        leading: Boolean,
        onPick: (String) -> Unit,
    ): LinearLayout = SheetUi.row(context, onClick = if (item.disabled) null else ({ onPick(item.id) })) {
        if (item.detail != null) gravity = Gravity.TOP
        if (item.disabled) alpha = 0.45f
        if (leading) {
            addView(
                glyph(context, item),
                LinearLayout.LayoutParams(context.dp(28), context.dp(22)).apply { marginEnd = context.dp(12) },
            )
        }
        addView(
            LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                addView(SheetUi.label(context, item.label))
                if (item.detail != null) {
                    addView(
                        SheetUi.label(context, item.detail, sizeSp = 13f, colorId = R.attr.operonMutedForeground).apply {
                            maxLines = 2
                            setPadding(0, context.dp(2), 0, 0)
                        },
                    )
                }
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT).apply { weight = 1f }
            },
        )
        if (active) {
            addView(
                SheetUi.icon(context, R.drawable.ic_check, 16, R.attr.operonBrand).apply {
                    (layoutParams as LinearLayout.LayoutParams).apply {
                        marginStart = context.dp(8)
                        if (item.detail != null) topMargin = context.dp(3)
                    }
                },
            )
        }
    }

    /** A 28dp slot holding the row's dot or glyph, centred. */
    private fun glyph(context: Context, item: Item): View = FrameLayout(context).apply {
        val dot = SheetUi.parseHex(item.dot)
        val drawable = item.symbol?.let(::drawableFor)
        when {
            dot != null -> addView(
                View(context).apply {
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(dot)
                    }
                },
                FrameLayout.LayoutParams(context.dp(8), context.dp(8), Gravity.CENTER),
            )
            drawable != null -> addView(
                SheetUi.icon(context, drawable, 17, R.attr.operonMutedForeground),
                FrameLayout.LayoutParams(context.dp(17), context.dp(17), Gravity.CENTER),
            )
        }
    }

    /** The web names glyphs as SF Symbols / iOS assets; these are the same lucide icons. */
    private fun drawableFor(symbol: String): Int? = when (symbol.removeSuffix(".fill")) {
        "GitCommit" -> R.drawable.ic_git_commit
        "circle.dashed" -> R.drawable.ic_circle_dashed
        "checkmark.shield" -> R.drawable.ic_shield_check
        "clock" -> R.drawable.ic_clock
        "sparkles" -> R.drawable.ic_sparkles
        "folder" -> R.drawable.ic_folder
        "arrow.triangle.branch" -> R.drawable.ic_git_branch
        else -> null
    }
}
