import { MapPinPlus } from 'lucide-react'
import { Button } from '@/components/ui/button'

interface Props {
  /** What the next dropped pin is for, in words. Null while nobody is aiming. */
  target: string | null
  canAddStop: boolean
  onAddStop: () => void
  onDrop: () => void
  onCancel: () => void
}

/** Starts adding a stop on the map, and says how to drop a pin. */
export function AimControls({ target, canAddStop, onAddStop, onDrop, onCancel }: Props) {
  if (target === null) {
    return (
      <Button variant="outline" className="self-start" disabled={!canAddStop} onClick={onAddStop}>
        <MapPinPlus />
        Add a stop on the map
      </Button>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="basis-full">
        Where is {target}? Click its place, or move the map until the pin is there. The arrow keys
        move the map, and plus and minus zoom.
      </p>
      <Button onClick={onDrop}>Drop the pin here</Button>
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  )
}
