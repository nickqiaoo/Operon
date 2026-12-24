/**
 * The one look of a form field: input, textarea, select and native select all
 * take it from here, on any surface (page, dialog, popover), light or dark.
 * A fill, no line. Hover and focus only deepen the fill (the caret says the
 * rest): no outline, no glow. The border is there for an invalid field.
 *
 * Use the ui/ components (Input, Textarea, SelectTrigger, NativeSelect,
 * SearchInput) and pass them size and layout only: height is `h-9` in a dialog
 * form, `h-8` in a settings row or toolbar. This constant is for a control that
 * none of them covers, such as a picker's trigger button.
 */
export const FIELD_SURFACE =
  "rounded-lg border border-transparent bg-field shadow-none outline-none transition-colors " +
  "placeholder:text-muted-foreground/70 hover:bg-field-hover data-[state=open]:bg-field-hover " +
  "focus-visible:bg-field-hover " +
  "aria-invalid:border-destructive " +
  "disabled:cursor-not-allowed disabled:opacity-50"

/**
 * A choice inside a FieldPanel (ui/field.tsx): the panel is the fill, so the
 * control has none and spans its row, value at the right end. The left part is
 * kept free for the label SelectRow lays over it.
 */
export const ROW_SURFACE =
  "w-full min-w-0 justify-end rounded-lg pl-[34%] pr-2.5 text-muted-foreground outline-none transition-colors " +
  "hover:bg-row-hover focus-visible:bg-row-hover data-[state=open]:bg-row-hover " +
  "disabled:cursor-not-allowed disabled:opacity-50"

/** The label above a field. */
export const FIELD_LABEL = "block text-xs font-medium text-muted-foreground"
