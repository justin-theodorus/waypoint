import { Download } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { formatMoment } from '@/dates'
import { discardNotAccepted } from '@/not-accepted/notAccepted'
import { saveAsFile } from '@/not-accepted/saveAsFile'
import { byReason, type ChangesWithReason, countChanges, tripNameOf } from '@/not-accepted/text'
import { useNotAccepted } from '@/not-accepted/useNotAccepted'
import type { NotAccepted } from '@/offline/database'

interface Props {
  userId: string
  /** The trip to show this for, or every trip if there is none. */
  tripId?: string
}

/** Lists the user's changes that were not accepted, until they discard the list. */
export function NotAcceptedChanges({ userId, tripId }: Props) {
  return useNotAccepted(userId)
    .filter((each) => tripId === undefined || each.tripId === tripId)
    .map((each) => (
      <ChangesToTrip
        key={each.tripId}
        notAccepted={each}
        onDiscard={() => {
          discardNotAccepted(userId, each).catch((error: unknown) =>
            console.error('The list could not be discarded', error),
          )
        }}
      />
    ))
}

function ChangesToTrip({
  notAccepted,
  onDiscard,
}: {
  notAccepted: NotAccepted
  onDiscard: () => void
}) {
  const { changes } = notAccepted
  const isOne = changes.length === 1
  return (
    <Card className="max-w-2xl">
      <CardContent className="flex flex-col gap-4">
        <Alert variant="destructive">
          <AlertTitle className="break-words">
            {countChanges(changes)} you made to {tripNameOf(notAccepted)} {isOne ? 'was' : 'were'}{' '}
            not accepted, so {isOne ? 'it is' : 'they are'} not on the trip.
          </AlertTitle>
        </Alert>
        {byReason(notAccepted).map((group) => (
          <ChangeList key={group.reason} {...group} />
        ))}
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => saveAsFile(notAccepted)}>
            <Download />
            Save as a file
          </Button>
          <DiscardButton onDiscard={onDiscard} />
        </div>
      </CardContent>
    </Card>
  )
}

function ChangeList({ reason, changes }: ChangesWithReason) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted-foreground">{reason}</p>
      <ul
        aria-label="Changes that were not accepted"
        className="flex max-h-80 flex-col gap-3 overflow-y-auto"
      >
        {changes.map(({ wallMs, action, value }, index) => (
          <li key={index} className="flex flex-col">
            <span className="break-words">{action}</span>
            {value !== null && (
              <span className="line-clamp-3 border-l-2 pl-2 break-words whitespace-pre-line">
                {value}
              </span>
            )}
            <time
              dateTime={new Date(wallMs).toISOString()}
              className="text-xs text-muted-foreground"
            >
              {formatMoment(wallMs)}
            </time>
          </li>
        ))}
      </ul>
    </div>
  )
}

function DiscardButton({ onDiscard }: { onDiscard: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost">Discard</Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard these changes?</AlertDialogTitle>
          <AlertDialogDescription>
            They are only in this browser. Save them as a file first if you want to keep them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onDiscard}>
            Discard
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
