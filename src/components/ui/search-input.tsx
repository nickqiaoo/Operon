import * as React from 'react'
import { Search } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Input } from './input'

/** The search box above a list: every page's is this one. `className` sizes the wrapper. */
function SearchInput({ className, ...props }: React.ComponentProps<'input'>) {
  return (
    <div data-slot="search-input" className={cn('relative h-8', className)}>
      <Search
        aria-hidden
        className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input type="search" className="h-full pl-8" {...props} />
    </div>
  )
}

export { SearchInput }
