import { type SyntheticEvent, useState } from 'react'
import { ApiError } from '@/api'

type ReadField = (name: string) => string

/** Runs an action when a form is submitted, and keeps what the form has to show about it. */
export function useSubmit(action: (field: ReadField) => Promise<void>) {
  const [error, setError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)

  async function run(fields: FormData) {
    setError(null)
    setIsBusy(true)
    try {
      await action((name) => readField(fields, name))
    } catch (cause) {
      if (!(cause instanceof ApiError)) throw cause
      setError(cause.message)
    } finally {
      setIsBusy(false)
    }
  }

  function onSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!isBusy) void run(new FormData(event.currentTarget))
  }

  return { error, isBusy, onSubmit }
}

function readField(fields: FormData, name: string): string {
  const value = fields.get(name)
  if (typeof value !== 'string') throw new Error(`the form has no text field ${name}`)
  return value
}
