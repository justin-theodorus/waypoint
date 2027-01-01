import type { ReactNode, Ref } from 'react'

interface Props {
  ref?: Ref<HTMLDivElement>
  children: ReactNode
}

/** Ideas and the days of a trip, side by side. */
export function DayRow({ ref, children }: Props) {
  return (
    <div
      ref={ref}
      data-board
      className="-mx-4 flex items-start gap-4 overflow-x-auto scroll-px-4 px-4 pt-px pb-20"
    >
      {children}
    </div>
  )
}
