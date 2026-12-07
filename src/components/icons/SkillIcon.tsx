import { useId, type SVGProps } from "react"
import { cn } from "@/lib/utils"

interface SkillIconProps extends SVGProps<SVGSVGElement> {
  /** `mono` for chips, menus, and sidebar; `color` for rich skill cards. */
  variant?: "mono" | "color"
}

const HEX_PATH =
  "M10.79 3.2 Q12 2.5 13.21 3.2 L18.99 6.55 Q20.2 7.25 20.2 8.65 L20.2 15.35 Q20.2 16.75 18.99 17.45 L13.21 20.8 Q12 21.5 10.79 20.8 L5.01 17.45 Q3.8 16.75 3.8 15.35 L3.8 8.65 Q3.8 7.25 5.01 6.55 Z"

/**
 * Isometric skill cube: layered right face in monochrome (`currentColor`) for
 * chips, mention lists, panels, and sidebar; vivid 3-face cube in `color` mode
 * for skill gallery cards.
 */
export function SkillIcon({ className, strokeWidth = 1.75, variant = "mono", ...props }: SkillIconProps) {
  const uid = useId()

  if (variant === "color") {
    const clipId = `${uid}-clip`
    const topGrad = `${uid}-top`
    const leftGrad = `${uid}-left`
    const rightGrad = `${uid}-right`
    return (
      <svg
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
        className={cn("size-6", className)}
        aria-hidden="true"
        {...props}
      >
        <defs>
          <clipPath id={clipId}>
            <path d={HEX_PATH} />
          </clipPath>
          <linearGradient id={topGrad} x1="4" y1="3" x2="20" y2="12" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="100%" stopColor="#F59E0B" />
          </linearGradient>
          <linearGradient id={leftGrad} x1="4" y1="7" x2="12" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FB7185" />
            <stop offset="100%" stopColor="#EC4899" />
          </linearGradient>
          <linearGradient id={rightGrad} x1="12" y1="12" x2="20" y2="21" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#8B5CF6" />
            <stop offset="100%" stopColor="#6366F1" />
          </linearGradient>
        </defs>
        <g clipPath={`url(#${clipId})`}>
          <polygon points="12,2.2 20.5,7.1 12,12.2 3.5,7.1" fill={`url(#${topGrad})`} />
          <polygon points="3.5,7.1 12.15,12 12.15,21.8 3.5,16.9" fill={`url(#${leftGrad})`} />
          <polygon points="20.5,7.1 11.85,12 11.85,21.8 20.5,16.9" fill={`url(#${rightGrad})`} />
        </g>
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("size-6", className)}
      aria-hidden="true"
      {...props}
    >
      <path d={HEX_PATH} />
      <path d="M4.1 7.42 L12 12 L19.9 7.42" />
      <path d="M12 12 V21.2" />
      <path d="M12 15.17 L19.9 10.59" />
      <path d="M12 18.33 L19.9 13.75" />
    </svg>
  )
}
