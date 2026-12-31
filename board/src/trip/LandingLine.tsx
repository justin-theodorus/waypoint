import { cn } from 'cn'
import { useEffect, useRef } from 'react'
import { NEAREST } from '@/trip/showing'

interface Props {
  of: 'stop' | 'day'
  /** Whether to scroll to it. A pointer is there already. */
  isFollowed: boolean
}

/** Marks where a moving stop or day would land, without moving what is around it. */
export function LandingLine({ of, isFollowed }: Props) {
  const line = useRef<HTMLElement>(null)
  useEffect(() => {
    if (isFollowed) line.current?.scrollIntoView(NEAREST)
  }, [isFollowed])
  const Line = of === 'stop' ? 'li' : 'div'
  return (
    <Line
      ref={(element: HTMLElement | null) => {
        line.current = element
      }}
      aria-hidden
      data-testid="landing"
      className={cn(
        'rounded-full bg-primary',
        of === 'stop' ? '-my-[5px] h-0.5' : '-mx-[9px] w-0.5 shrink-0 self-stretch',
      )}
    />
  )
}
