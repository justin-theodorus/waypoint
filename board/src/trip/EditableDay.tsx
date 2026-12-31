import { useDraggable } from '@dnd-kit/react'
import { idKey } from '@waypoint/core'
import { Ellipsis } from 'lucide-react'
import { type ComponentProps, useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { DayColumn } from '@/trip/DayColumn'
import { MoveHandle, type MoveHandleProps } from '@/trip/MoveHandle'
import { NEAREST, type ShowProps } from '@/trip/showing'

interface MenuProps {
  number: number
  /** Whether the trip can have more days. */
  canAddDay: boolean
  onAddDayBefore: () => void
  onDelete: () => void
}

type Props = Omit<ComponentProps<typeof DayColumn>, 'ref' | 'actions'> &
  MenuProps &
  MoveHandleProps &
  ShowProps

/** A day that can be moved and deleted, and have others added before it. */
export function EditableDay({
  moveHelpId,
  isLifted,
  onLift,
  onDrop,
  showRequest,
  onShown,
  canAddDay,
  onAddDayBefore,
  onDelete,
  ...column
}: Props) {
  const { day, number } = column
  const { ref, handleRef } = useDraggable({ id: idKey(day.id) })
  const handle = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!showRequest) return
    if (showRequest.focus) handle.current?.focus()
    handle.current?.closest('section')?.scrollIntoView(NEAREST)
    onShown()
  }, [showRequest, onShown])

  return (
    <DayColumn
      {...column}
      ref={ref}
      actions={
        <>
          <MoveHandle
            name={`Day ${number}`}
            buttonRef={handle}
            handleRef={handleRef}
            moveHelpId={moveHelpId}
            isLifted={isLifted}
            onLift={onLift}
            onDrop={onDrop}
          />
          <DayMenu
            number={number}
            canAddDay={canAddDay}
            onAddDayBefore={onAddDayBefore}
            onDelete={onDelete}
          />
        </>
      }
    />
  )
}

function DayMenu({ number, canAddDay, onAddDayBefore, onDelete }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Options for Day ${number}`}
          className="text-muted-foreground"
        >
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto">
        <DropdownMenuItem disabled={!canAddDay} onSelect={onAddDayBefore}>
          Add a day before
        </DropdownMenuItem>
        <DropdownMenuItem variant="destructive" onSelect={onDelete}>
          Delete day
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
