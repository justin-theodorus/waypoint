import { Plus } from 'lucide-react'
import { type SyntheticEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MAX_TITLE_LENGTH } from '@/limits'

interface Props {
  dayNumber: number
  /** Whether the trip can have more stops. */
  canAddStop: boolean
  onAddStop: (name: string) => void
}

export function AddStop({ dayNumber, canAddStop, onAddStop }: Props) {
  const [name, setName] = useState('')

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    if (!name.trim()) return
    onAddStop(name.trim())
    setName('')
  }

  return (
    <form onSubmit={onSubmit} className="flex gap-2">
      <Input
        aria-label={`New stop on day ${dayNumber}`}
        placeholder="Add a stop"
        value={name}
        maxLength={MAX_TITLE_LENGTH}
        disabled={!canAddStop}
        onChange={(event) => setName(event.target.value)}
      />
      <Button
        type="submit"
        size="icon"
        variant="outline"
        disabled={!canAddStop}
        aria-label={`Add stop to day ${dayNumber}`}
      >
        <Plus />
      </Button>
    </form>
  )
}
