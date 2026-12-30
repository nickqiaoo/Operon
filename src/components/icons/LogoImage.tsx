import type { ComponentProps, CSSProperties } from 'react'
import type { BrandLogo } from '@/lib/lobe-icons'
import { cn } from '@/lib/utils'

/** The one place a brand logo becomes an <img>, so light and dark stay right everywhere. */
export function LogoImage({
  logo,
  alt = '',
  className,
  style,
  ...props
}: Omit<ComponentProps<'img'>, 'src'> & { logo: BrandLogo }) {
  return (
    <img
      {...props}
      src={logo.src}
      alt={alt}
      className={cn(
        'object-contain',
        logo.mono && 'dark:invert',
        logo.darkSrc && 'dark:[content:var(--logo-dark)]',
        className,
      )}
      style={logo.darkSrc ? ({ ...style, '--logo-dark': `url("${logo.darkSrc}")` } as CSSProperties) : style}
    />
  )
}
