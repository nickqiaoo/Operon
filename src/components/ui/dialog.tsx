"use client"

import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { XIcon } from "lucide-react"

import { useBackHandler } from "@/hooks/useAndroidBackButton"
import { cn } from "@/lib/utils"

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  useBackHandler(!!props.open && !!props.onOpenChange, () => props.onOpenChange?.(false))
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-scrim backdrop-blur-[2px] motion-reduce:animate-none",
        className
      )}
      {...props}
    />
  )
}

/**
 * Radix focuses the first control on open. That is right for a field to type in,
 * but a button would open with a focus ring nobody asked for: focus the dialog
 * itself instead. Tab still reaches the button, ring and all.
 */
function focusOnOpen(event: Event) {
  const content = event.currentTarget
  if (event.defaultPrevented || !(content instanceof HTMLElement)) return
  const first = content.querySelector("input:not([type=hidden], :disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [contenteditable=true], [tabindex='0']")
  if (first?.matches("input:not([type=checkbox], [type=radio]), textarea, [contenteditable=true]")) return
  event.preventDefault()
  content.focus({ preventScroll: true })
}

function DialogContent({
  className,
  children,
  showCloseButton = true,
  overlayClassName,
  onOpenAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  overlayClassName?: string
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          "bg-dialog text-dialog-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 grid w-full max-w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] gap-4 rounded-xl border border-border/60 p-6 shadow-modal duration-200 outline-none motion-reduce:animate-none sm:max-w-lg dark:border-white/[0.09]",
          className
        )}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event)
          focusOnOpen(event)
        }}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            className="absolute top-3.5 right-3.5 phone:top-1 phone:right-1 phone:size-11 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent-hover hover:text-foreground active:bg-accent-active focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
          >
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  )
}

/**
 * The action row, divided from the dialog body by a full-bleed rule.
 *
 * Two details do the work. The rule runs edge to edge instead of stopping
 * inside the padding: an inset line ends in mid-air just left of the buttons,
 * which frames the empty stretch there instead of closing it off. And the row
 * is tight — the old inset-line-plus-`p-6` version stacked ~76px of chrome
 * under the content, enough that the emptiness beside the buttons became the
 * loudest thing in a short dialog.
 *
 * No fill: the row is part of the dialog surface, and tinting it only trades
 * one kind of visual noise for another.
 *
 * The negative margins assume DialogContent's default `p-6`; a dialog that
 * changes that padding (e.g. `p-0`) neutralizes them with `mx-0 mb-0` and sets
 * its own `px-*`.
 *
 * On a phone the buttons grow to 44px whatever height they ask for.
 */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-6 -mb-6 flex shrink-0 flex-col-reverse gap-2 border-t border-border/40 px-6 py-3.5 phone:[&_button]:h-11 phone:[&_button]:min-w-11 sm:flex-row sm:items-center sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-base leading-snug font-semibold", className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
