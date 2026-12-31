import { Alert, AlertAction, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

interface Props {
  text: string
  canRestore: boolean
  onRestore: () => void
}

/** Says that what is being edited is no longer on the trip. */
export function GoneNotice({ text, canRestore, onRestore }: Props) {
  return (
    <Alert>
      <AlertTitle>{text}</AlertTitle>
      <AlertAction>
        <Button size="xs" variant="outline" disabled={!canRestore} onClick={onRestore}>
          Restore
        </Button>
      </AlertAction>
    </Alert>
  )
}
