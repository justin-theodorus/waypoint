import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { MAX_OPERATIONS } from '@/limits'

const OPERATIONS_LEFT_WARNING = 1_000

interface Props {
  operationCount: number
  isOwner: boolean
}

/** Tells editors that a trip will soon take no more changes, or that it takes none any more. */
export function ChangeLimit({ operationCount, isOwner }: Props) {
  if (operationCount < MAX_OPERATIONS - OPERATIONS_LEFT_WARNING) return null
  const isFull = operationCount >= MAX_OPERATIONS
  return (
    <Alert>
      <AlertTitle>
        {isFull
          ? 'This trip is full, so it cannot be changed any more.'
          : `This trip is almost full. It can take at most ${inWords(MAX_OPERATIONS - operationCount)}.`}
      </AlertTitle>
      <AlertDescription>
        <p>
          {isFull
            ? 'Its history keeps every change, so deleting or voting would only add another. Everyone on the trip can still read it. To go on planning, create a new trip.'
            : 'Its history keeps every change, and deleting something is a change too, so nobody can make room. Once it is full, everyone can still read it, but not change it.'}
        </p>
        {isFull && isOwner && <p>You can still share it, manage its members and delete it.</p>}
      </AlertDescription>
    </Alert>
  )
}

const inWords = (count: number) =>
  count === 1 ? '1 more change' : `${count.toLocaleString('en')} more changes`
