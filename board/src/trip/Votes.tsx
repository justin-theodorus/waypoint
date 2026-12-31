import type { Stop } from '@waypoint/core'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { stopName } from '@/trip/stopName'
import type { NameOf } from '@/trip/useMemberNames'

interface TallyProps {
  stop: Stop
  /** The user who is signed in. */
  userId: string
  nameOf: NameOf
}

interface Props extends TallyProps {
  /** Called with null to take the vote back. */
  onVote: (value: boolean | null) => void
}

/** The votes on a stop, with buttons for the user's own. */
export function Votes({ stop, nameOf, userId, onVote }: Props) {
  const name = stopName(stop)
  const hasYes = stop.yesVotes.includes(userId)
  const hasNo = stop.noVotes.includes(userId)
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        size="icon"
        variant={hasYes ? 'default' : 'outline'}
        aria-label={`Vote yes on ${name}`}
        aria-pressed={hasYes}
        onClick={() => onVote(hasYes ? null : true)}
      >
        <ThumbsUp />
      </Button>
      <Button
        size="icon"
        variant={hasNo ? 'default' : 'outline'}
        aria-label={`Vote no on ${name}`}
        aria-pressed={hasNo}
        onClick={() => onVote(hasNo ? null : false)}
      >
        <ThumbsDown />
      </Button>
      <div className="ml-2">
        <VoteTally stop={stop} userId={userId} nameOf={nameOf} />
      </div>
    </div>
  )
}

/** How many voted yes and no on a stop, which opens to who they are. Nothing without votes. */
export function VoteTally({ stop, userId, nameOf }: TallyProps) {
  const { yesVotes, noVotes } = stop
  if (yesVotes.length + noVotes.length === 0) return null
  const tally = `${yesVotes.length} yes, ${noVotes.length} no`
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="-ml-2 px-2 text-muted-foreground tabular-nums"
          aria-label={`${tally}. Who voted on ${stopName(stop)}`}
        >
          {tally}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={16}
        aria-label={`Votes on ${stopName(stop)}`}
        className="max-h-(--radix-popover-content-available-height) w-56 overflow-y-auto"
      >
        <Voters answer="Yes" voterIds={yesVotes} userId={userId} nameOf={nameOf} />
        <Voters answer="No" voterIds={noVotes} userId={userId} nameOf={nameOf} />
      </PopoverContent>
    </Popover>
  )
}

interface VotersProps extends Omit<TallyProps, 'stop'> {
  answer: 'Yes' | 'No'
  voterIds: readonly string[]
}

function Voters({ answer, voterIds, userId, nameOf }: VotersProps) {
  if (voterIds.length === 0) return null
  const voters = voterIds
    .map((id) => ({ id, name: nameOf(id) }))
    .toSorted(
      (a, b) => Number(b.id === userId) - Number(a.id === userId) || a.name.localeCompare(b.name),
    )
  return (
    <div>
      <p className="font-medium">{answer}</p>
      <ul aria-label={answer} className="text-muted-foreground">
        {voters.map(({ id, name }) => (
          <li key={id} className="break-words">
            {name}
          </li>
        ))}
      </ul>
    </div>
  )
}
