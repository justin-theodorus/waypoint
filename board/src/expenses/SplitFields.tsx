import type { Ref } from 'react'
import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { inField, IS_IN, type ReadDraft, shareField, SPLIT_TYPES } from '@/expenses/expenseDraft'
import type { FieldProps } from '@/expenses/MoneyFields'
import type { ShownTraveller } from '@/expenses/travellers'

interface Props {
  ref: Ref<HTMLFieldSetElement>
  field: (name: string) => FieldProps
  travellers: readonly ShownTraveller[]
  read: ReadDraft
}

/** How an expense is split, and between whom. */
export function SplitFields({ ref, field, travellers, read }: Props) {
  const { wrongShares, splitError } = read
  const isExact = field('split').value === 'exact'
  const errorId = `${field('split').id}-error`
  return (
    <>
      <Field>
        <FieldLabel htmlFor={field('split').id}>Split</FieldLabel>
        <NativeSelect {...field('split')}>
          {Object.entries(SPLIT_TYPES).map(([type, name]) => (
            <NativeSelectOption key={type} value={type}>
              {name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Field>
      <FieldSet ref={ref} className="gap-2" aria-describedby={errorId}>
        <FieldLegend variant="label">Paid for</FieldLegend>
        {travellers.map(({ key, label }) =>
          isExact ? (
            <ExactShare
              key={key}
              label={label}
              field={field(shareField(key))}
              isWrong={wrongShares.has(key)}
            />
          ) : (
            <EqualShare key={key} label={label} field={field(inField(key))} />
          ),
        )}
        <output id={errorId} className="text-sm text-destructive">
          {splitError}
        </output>
      </FieldSet>
    </>
  )
}

function EqualShare({ label, field }: { label: string; field: FieldProps }) {
  const { id, value, onChange } = field
  return (
    <Field orientation="horizontal">
      <Checkbox
        id={id}
        checked={value === IS_IN}
        onCheckedChange={(isIn) => onChange({ target: { value: isIn ? IS_IN : '' } })}
      />
      <FieldLabel htmlFor={id} className="min-w-0 break-words">
        {label}
      </FieldLabel>
    </Field>
  )
}

interface ExactShareProps {
  label: string
  field: FieldProps
  isWrong: boolean
}

function ExactShare({ label, field, isWrong }: ExactShareProps) {
  return (
    <Field orientation="horizontal" data-invalid={isWrong}>
      <FieldLabel htmlFor={field.id} className="min-w-0 break-words">
        {label}
      </FieldLabel>
      <Input
        {...field}
        className="w-28 shrink-0 text-right"
        inputMode="decimal"
        autoComplete="off"
        aria-invalid={isWrong}
      />
    </Field>
  )
}
