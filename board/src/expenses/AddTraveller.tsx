import { Plus } from 'lucide-react'
import { type SyntheticEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MAX_TITLE_LENGTH, MAX_TRAVELLERS } from '@/limits'

interface Props {
  /** Whether the trip can have more travellers. */
  canAdd: boolean
  onAdd: (name: string) => void
}

export function AddTraveller({ canAdd, onAdd }: Props) {
  const [name, setName] = useState('')

  function onSubmit(event: SyntheticEvent) {
    event.preventDefault()
    if (!name.trim()) return
    onAdd(name.trim())
    setName('')
  }

  return (
    <>
      <form onSubmit={onSubmit} className="flex gap-2">
        <Input
          aria-label="New traveller"
          placeholder="Add a traveller"
          value={name}
          maxLength={MAX_TITLE_LENGTH}
          disabled={!canAdd}
          onChange={(event) => setName(event.target.value)}
        />
        <Button
          type="submit"
          size="icon"
          variant="outline"
          disabled={!canAdd}
          aria-label="Add traveller"
        >
          <Plus />
        </Button>
      </form>
      {!canAdd && (
        <p className="text-muted-foreground">
          This trip has {MAX_TRAVELLERS} travellers, and that is the limit.
        </p>
      )}
    </>
  )
}
