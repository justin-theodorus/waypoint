import { useId, useRef, useState } from 'react'

/**
 * What is typed in the fields of an editor, until it is saved.
 *
 * A field shows what others make of it until it is changed here.
 */
export function useDraft<Field extends string>(saved: Readonly<Record<Field, string | null>>) {
  const id = useId()
  const [typed, setTyped] = useState<Partial<Record<Field, string>>>({})
  const [hasFailed, setHasFailed] = useState(false)
  const isSaving = useRef(false)

  const field = (name: Field) => ({
    id: `${id}-${name}`,
    value: typed[name] ?? saved[name] ?? '',
    onChange: (event: { target: { value: string } }) =>
      setTyped({ ...typed, [name]: event.target.value }),
  })

  /** Make one change at a time, and remember whether it could not be saved. */
  async function run(change: () => Promise<boolean>) {
    if (isSaving.current) return
    isSaving.current = true
    setHasFailed(!(await change()))
    isSaving.current = false
  }

  return { id, typed, field, run, hasFailed, hasTyped: Object.keys(typed).length > 0 }
}
