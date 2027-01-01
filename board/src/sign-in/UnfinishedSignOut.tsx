import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

interface Props {
  /** Why it could not be finished, or null while it goes on. */
  problem: string | null
  onRetry: () => void
}

/**
 * Shown instead of the trips, and without a way back to them, because whoever sees this may not be
 * the one who signed out.
 */
export function UnfinishedSignOut({ problem, onRetry }: Props) {
  if (problem === null) return <p className="text-muted-foreground">Signing you out.</p>
  return (
    <>
      <Alert variant="destructive">
        <AlertTitle>You are not signed out yet.</AlertTitle>
        <AlertDescription>{problem}</AlertDescription>
      </Alert>
      <Button className="self-start" onClick={onRetry}>
        Try again
      </Button>
    </>
  )
}
