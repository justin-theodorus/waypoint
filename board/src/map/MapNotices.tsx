import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

interface Props {
  hasFailed: boolean
  isBaseMapMissing: boolean
  onRetry: () => void
}

/** Explains why there is no map, or only the pins. */
export function MapNotices({ hasFailed, isBaseMapMissing, onRetry }: Props) {
  return (
    <>
      {hasFailed && (
        <Alert>
          <AlertTitle>The map cannot be shown in this browser.</AlertTitle>
          <AlertDescription>Reload the page to try again. Your stops are below.</AlertDescription>
        </Alert>
      )}
      {isBaseMapMissing && (
        <Alert>
          <AlertTitle>The base map needs a connection, and some of it is missing.</AlertTitle>
          <AlertDescription>Your pins and the names of your stops are still here.</AlertDescription>
          <AlertAction>
            <Button size="xs" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </AlertAction>
        </Alert>
      )}
    </>
  )
}
