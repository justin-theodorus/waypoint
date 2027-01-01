import type { ReactNode } from 'react'
import type { ShownTraveller } from '@/expenses/travellers'
import type { NameOf } from '@/trip/MemberNames'

interface Props {
  travellers: readonly ShownTraveller[]
  userId: string
  /** What to call the member that a traveller is linked to. */
  nameOf: NameOf
  /** Shows the name in another way, such as a button. */
  renderName?: (traveller: ShownTraveller) => ReactNode
}

export function TravellerList({ travellers, userId, nameOf, renderName }: Props) {
  if (travellers.length === 0) {
    return <p className="text-muted-foreground">Expenses are split between travellers.</p>
  }
  return (
    <ul aria-label="All travellers" className="flex flex-col gap-1">
      {travellers.map((traveller) => (
        <li key={traveller.key} className="flex min-h-8 items-center justify-between gap-2">
          {renderName?.(traveller) ?? (
            <span className="min-w-0 break-words">{traveller.label}</span>
          )}
          {traveller.member !== null && traveller.member !== userId && (
            <span className="min-w-0 text-right break-words text-muted-foreground">
              {nameOf(traveller.member)}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
