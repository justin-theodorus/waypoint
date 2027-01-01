import type { Trip } from '@waypoint/core'
import { Balances } from '@/expenses/Balances'
import { EditableExpenses } from '@/expenses/EditableExpenses'
import { ExpenseList } from '@/expenses/ExpenseList'
import { ExpensePanels } from '@/expenses/ExpensePanels'
import { TravellerList } from '@/expenses/TravellerList'
import { showTravellers } from '@/expenses/travellers'
import type { Names } from '@/trip/MemberNames'
import type { TripSync } from '@/trip/TripSync'

interface Props {
  trip: Trip
  sync: TripSync
  userId: string
  names: Names
  canEdit: boolean
}

/** What was spent on a trip, who owes whom and the travellers it is split between. */
export function Expenses({ canEdit, sync, ...props }: Props) {
  return canEdit ? <EditableExpenses sync={sync} {...props} /> : <ReadOnlyExpenses {...props} />
}

function ReadOnlyExpenses({ trip, userId, names }: Pick<Props, 'trip' | 'userId' | 'names'>) {
  const travellers = showTravellers(trip, userId)
  return (
    <ExpensePanels
      expenses={<ExpenseList expenses={trip.expenses} travellers={travellers} />}
      balances={<Balances balances={trip.balances} travellers={travellers} />}
      travellers={
        <TravellerList
          travellers={travellers.all.filter(({ isRemoved }) => !isRemoved)}
          userId={userId}
          nameOf={names.nameOf}
        />
      }
    />
  )
}
