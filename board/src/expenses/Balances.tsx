import { type Balance, idKey } from '@waypoint/core'
import type { MouseEvent } from 'react'
import { Button } from '@/components/ui/button'
import { currencyName, formatMoney } from '@/expenses/money'
import { type Payment, settleUp } from '@/expenses/settleUp'
import type { ShownTravellers } from '@/expenses/travellers'

interface Props {
  balances: readonly Balance[]
  travellers: ShownTravellers
  /** Without it, a suggested payment cannot be recorded. */
  onRecord?: (payment: Payment, event: MouseEvent<HTMLButtonElement>) => void
}

/** What everyone is owed or owes in each currency, and who should pay whom. */
export function Balances({ balances, travellers, onRecord }: Props) {
  if (balances.length === 0) {
    return <p className="text-muted-foreground">Balances show here once there is an expense.</p>
  }
  const currencies = [...new Set(balances.map(({ currency }) => currency))]
  return currencies.map((currency) => {
    const inCurrency = balances.filter((balance) => balance.currency === currency)
    const payments = settleUp(inCurrency)
    return (
      <div key={currency} className="flex flex-col gap-2">
        <h4 className="font-medium">{currencyName(currency)}</h4>
        <ul aria-label={`Balances in ${currency}`} className="flex flex-col gap-1">
          {inCurrency.map((balance) => (
            <li key={idKey(balance.traveller)} className="break-words">
              {travellers.labelOf(balance.traveller)} {describeBalance(balance)}
            </li>
          ))}
        </ul>
        {payments.length > 0 && (
          <>
            <h5 className="mt-1 text-muted-foreground">Settle up</h5>
            <ul aria-label={`Settle up in ${currency}`} className="flex flex-col gap-1">
              {payments.map((payment) => (
                <SuggestedPayment
                  key={`${idKey(payment.from)} ${idKey(payment.to)}`}
                  text={describePayment(payment, travellers)}
                  onRecord={onRecord && ((event) => onRecord(payment, event))}
                />
              ))}
            </ul>
          </>
        )}
      </div>
    )
  })
}

interface SuggestedPaymentProps {
  text: string
  onRecord?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined
}

function SuggestedPayment({ text, onRecord }: SuggestedPaymentProps) {
  return (
    <li className="flex min-h-7 items-center justify-between gap-2">
      <span className="min-w-0 break-words">{text}</span>
      {onRecord && (
        <Button size="sm" variant="outline" aria-label={`Record: ${text}`} onClick={onRecord}>
          Record
        </Button>
      )}
    </li>
  )
}

function describeBalance({ amount, currency }: Balance): string {
  if (amount === 0) return 'is settled up'
  return `${amount > 0 ? 'is owed' : 'owes'} ${formatMoney(Math.abs(amount), currency)}`
}

const describePayment = (
  { from, to, amount, currency }: Payment,
  { labelOf }: ShownTravellers,
): string => `${labelOf(from)} pays ${labelOf(to)} ${formatMoney(amount, currency)}`
