import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { formatMoment } from '@/dates'
import type { HistoryEntry } from '@/history/describe'
import { LongText } from '@/history/LongText'
import type { NameOf } from '@/trip/MemberNames'

interface Props {
  entry: HistoryEntry
  nameOf: NameOf
  /** Null if there is nothing to restore, or no right to. Returns whether it was saved. */
  onRestore: (() => Promise<boolean>) | null
  /** Whether the trip has room for what this would bring back. */
  hasRoom: boolean
}

export function HistoryItem({ entry, nameOf, onRestore, hasRoom }: Props) {
  const item = useRef<HTMLLIElement>(null)
  const isRestoring = useRef(false)
  const { author, wallMs, action, value, note, replacement, restorable } = entry

  async function onClick() {
    if (!onRestore || isRestoring.current) return
    isRestoring.current = true
    const isRestored = await onRestore()
    isRestoring.current = false
    // The button goes away with the focus once there is nothing to restore.
    if (isRestored) item.current?.focus()
  }

  return (
    <li
      ref={item}
      tabIndex={-1}
      className="flex items-start gap-3 p-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <div className="flex min-w-0 grow flex-col gap-1">
        <p className="break-words">
          <bdi className="font-medium">{nameOf(author)}</bdi> {action}
        </p>
        <Moment wallMs={wallMs} />
        {value !== null && <LongText text={value} />}
        {note && <p className="break-words text-muted-foreground">{note}</p>}
        {replacement && (
          <div className="mt-1 border-l-2 pl-3 text-muted-foreground">
            <p className="break-words">
              <bdi>{nameOf(replacement.author)}</bdi>{' '}
              {replacement.value === null ? 'removed' : 'replaced'} this,{' '}
              <Moment wallMs={replacement.wallMs} />
            </p>
            {replacement.value !== null && <LongText text={replacement.value} />}
          </div>
        )}
      </div>
      {onRestore && restorable && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Restore ${restorable.name}`}
          disabled={!hasRoom}
          onClick={() => void onClick()}
        >
          Restore
        </Button>
      )}
    </li>
  )
}

function Moment({ wallMs }: { wallMs: number }) {
  const moment = new Date(wallMs).toISOString()
  return (
    <time dateTime={moment} className="text-muted-foreground">
      {formatMoment(moment)}
    </time>
  )
}
