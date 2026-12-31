import type { ReactNode } from 'react'
import { Panel } from '@/expenses/Panel'

interface Props {
  expenses: ReactNode
  balances: ReactNode
  travellers: ReactNode
}

/** Side by side on a wide screen, and below each other on a phone. */
export function ExpensePanels({ expenses, balances, travellers }: Props) {
  return (
    <div className="grid items-start gap-4 pb-20 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Panel title="Expenses">{expenses}</Panel>
      <div className="flex flex-col gap-4">
        <Panel title="Balances">{balances}</Panel>
        <Panel title="Travellers">{travellers}</Panel>
      </div>
    </div>
  )
}
