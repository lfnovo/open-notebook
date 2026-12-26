'use client'

import { AlignLeft, AlignRight, ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Send, type LucideProps } from 'lucide-react'
import { useDirection } from '@radix-ui/react-direction'

import { cn } from '@/lib/utils'

// Icons that point along the reading direction. Each one reads the direction
// from the Radix context that I18nProvider supplies, so "start" is left in a
// left-to-right language and right in a right-to-left one.

/** Points to the start side: back, collapse, previous. */
export function ChevronStart(props: LucideProps) {
  return useDirection() === 'rtl' ? <ChevronRight {...props} /> : <ChevronLeft {...props} />
}

/** Points to the end side: forward, next, disclosure, submenu. */
export function ChevronEnd(props: LucideProps) {
  return useDirection() === 'rtl' ? <ChevronLeft {...props} /> : <ChevronRight {...props} />
}

/** Points to the start side: back navigation. */
export function ArrowStart(props: LucideProps) {
  return useDirection() === 'rtl' ? <ArrowRight {...props} /> : <ArrowLeft {...props} />
}

/** Points to the end side: continue, go to. */
export function ArrowEnd(props: LucideProps) {
  return useDirection() === 'rtl' ? <ArrowLeft {...props} /> : <ArrowRight {...props} />
}

/** The send icon, mirrored so it points forward in the reading direction. */
export function SendDirectional({ className, ...props }: LucideProps) {
  return <Send className={cn(className, useDirection() === 'rtl' && '-scale-x-100')} {...props} />
}

/** Text aligned to the start edge. */
export function AlignStart(props: LucideProps) {
  return useDirection() === 'rtl' ? <AlignRight {...props} /> : <AlignLeft {...props} />
}
