import type { Trip } from '@waypoint/core'
import type { Role, User } from '@/api'
import { Balances } from '@/expenses/Balances'
import { EditableExpenses } from '@/expenses/EditableExpenses'
import { ExpenseList } from '@/expenses/ExpenseList'
import { ExpensePanels } from '@/expenses/ExpensePanels'
import { TravellerList } from '@/expenses/TravellerList'
import { showTravellers } from '@/expenses/travellers'
import type { TripSync } from '@/trip/TripSync'

interface Props {
  trip: Trip
  tripId: string
  sync: TripSync
  user: User
  /** Null until it is known. Then nothing can be changed yet. */
  role: Role | null
}

/** What was spent on a trip, who owes whom and the travellers it is split between. */
export function Expenses({ role, sync, tripId, ...props }: Props) {
  if (role === 'owner' || role === 'editor') {
    return <EditableExpenses role={role} sync={sync} tripId={tripId} {...props} />
  }
  return <ReadOnlyExpenses {...props} />
}

function ReadOnlyExpenses({ trip, user }: Pick<Props, 'trip' | 'user'>) {
  const travellers = showTravellers(trip, user.id)
  return (
    <ExpensePanels
      expenses={<ExpenseList expenses={trip.expenses} travellers={travellers} />}
      balances={<Balances balances={trip.balances} travellers={travellers} />}
      travellers={
        <TravellerList
          travellers={travellers.all.filter(({ isRemoved }) => !isRemoved)}
          userId={user.id}
        />
      }
    />
  )
}
