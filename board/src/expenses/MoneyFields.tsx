import type { Ref } from 'react'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from '@/components/ui/native-select'
import { CURRENCIES, currencyName } from '@/expenses/money'

export interface FieldProps {
  id: string
  value: string
  onChange: (event: { target: { value: string } }) => void
}

interface Props {
  amount: FieldProps
  currency: FieldProps
  /** The currencies of the trip so far, which come first. */
  usedCurrencies: readonly string[]
  amountError: string | null
  amountInput: Ref<HTMLInputElement>
}

/** An amount and its currency. */
export function MoneyFields(props: Props) {
  const { amount, currency, usedCurrencies, amountError, amountInput } = props
  const others = CURRENCIES.filter((each) => !usedCurrencies.includes(each))
  return (
    <>
      <Field data-invalid={amountError !== null}>
        <FieldLabel htmlFor={amount.id}>Amount</FieldLabel>
        <Input
          {...amount}
          ref={amountInput}
          required
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={amountError !== null}
          aria-describedby={amountError === null ? undefined : `${amount.id}-error`}
        />
        {amountError !== null && <FieldError id={`${amount.id}-error`}>{amountError}</FieldError>}
      </Field>
      <Field>
        <FieldLabel htmlFor={currency.id}>Currency</FieldLabel>
        <NativeSelect {...currency} required>
          <NativeSelectOption value="">Choose a currency</NativeSelectOption>
          {usedCurrencies.length > 0 && (
            <NativeSelectOptGroup label="On this trip">
              <CurrencyOptions currencies={usedCurrencies} />
            </NativeSelectOptGroup>
          )}
          <NativeSelectOptGroup label="Others">
            <CurrencyOptions currencies={others} />
          </NativeSelectOptGroup>
        </NativeSelect>
      </Field>
    </>
  )
}

function CurrencyOptions({ currencies }: { currencies: readonly string[] }) {
  return currencies.map((currency) => (
    <NativeSelectOption key={currency} value={currency}>
      {currencyName(currency)}
    </NativeSelectOption>
  ))
}
