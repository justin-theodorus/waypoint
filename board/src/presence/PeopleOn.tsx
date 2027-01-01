import { cn } from 'cn'
import { MousePointer2 } from 'lucide-react'
import { useCallback, useSyncExternalStore } from 'react'
import { colorOf } from '@/presence/colors'
import { type Person, type Pointer, type Target, targetKey } from '@/presence/presence'
import { usePresence } from '@/presence/PresenceContext'

/**
 * The pointers of others over a day or a stop, and a frame around it while one of them moves it.
 *
 * It goes inside the element, which must be positioned. Screen readers get the list of people.
 */
export function PeopleOn({ target }: { target: Target }) {
  const { presence, nameOf } = usePresence()
  const key = targetKey(target)
  const people = useSyncExternalStore(
    presence.subscribe,
    useCallback(() => presence.getOthersOn(key), [presence, key]),
  )
  const isOn = (other: Target | null) => other !== null && targetKey(other) === key
  return people.map((person) => (
    <Marks
      key={person.userId}
      person={person}
      name={nameOf(person.userId)}
      pointer={isOn(person.place) ? person.pointer : null}
      isMoving={isOn(person.dragging)}
    />
  ))
}

interface Props {
  person: Person
  name: string
  pointer: Pointer | null
  isMoving: boolean
}

function Marks({ person, name, pointer, isMoving }: Props) {
  const color = colorOf(person.userId)
  return (
    <>
      {isMoving && (
        <span
          aria-hidden
          data-testid="moved-by-other"
          className={cn(
            'pointer-events-none absolute inset-0 rounded-[inherit] ring-2',
            color.ring,
          )}
        />
      )}
      {pointer && (
        <span
          aria-hidden
          data-testid="pointer"
          className="pointer-events-none absolute z-10 size-4 transition-[left,top] duration-100 ease-linear motion-reduce:transition-none"
          style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}
        >
          <MousePointer2
            className={cn('size-4 max-w-none -translate-1/6', color.text, color.fill)}
          />
          {/* The name is no text on the page, which would become part of the stop. */}
          <span
            data-name={name}
            className={cn(
              'absolute w-max after:block after:max-w-32 after:truncate after:rounded-md after:px-1.5 after:py-0.5 after:text-xs after:text-white after:content-[attr(data-name)]',
              color.label,
              pointer.x > 0.5 ? 'right-full' : 'left-3',
              pointer.y > 0.5 ? 'bottom-full' : 'top-3',
            )}
          />
        </span>
      )}
    </>
  )
}
