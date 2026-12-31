import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import type { FieldProps } from '@/expenses/MoneyFields'
import type { ShownTraveller } from '@/expenses/travellers'

interface Props {
  label: string
  field: FieldProps
  travellers: readonly ShownTraveller[]
}

/** Chooses one traveller. */
export function TravellerSelect({ label, field, travellers }: Props) {
  const isShown = travellers.some(({ key }) => key === field.value)
  return (
    <Field>
      <FieldLabel htmlFor={field.id}>{label}</FieldLabel>
      <NativeSelect {...field} value={isShown ? field.value : ''} required>
        <NativeSelectOption value="">Choose a traveller</NativeSelectOption>
        {travellers.map((traveller) => (
          <NativeSelectOption key={traveller.key} value={traveller.key}>
            {traveller.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Field>
  )
}
