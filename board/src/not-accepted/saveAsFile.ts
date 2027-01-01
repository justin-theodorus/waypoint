import { formatMoment } from '@/dates'
import { byReason, countChanges, tripNameOf } from '@/not-accepted/text'
import type { NotAccepted } from '@/offline/database'

// Long enough for a browser that asks where to put the file.
const KEEP_FILE_MS = 60_000

/** Give the user a text file with the changes to a trip that were not accepted. */
export function saveAsFile(notAccepted: NotAccepted): void {
  const file = new Blob([fileText(notAccepted)], { type: 'text/plain;charset=utf-8' })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = `${tripNameOf(notAccepted)} - changes not accepted.txt`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), KEEP_FILE_MS)
}

function fileText(notAccepted: NotAccepted): string {
  const { changes } = notAccepted
  const heading = `${countChanges(changes)} to ${oneLine(tripNameOf(notAccepted))} not accepted`
  const parts = byReason(notAccepted).flatMap(({ reason, changes: group }) => [
    reason,
    ...group.map(({ wallMs, action, value }) =>
      [formatMoment(wallMs), oneLine(action), ...(value === null ? [] : [indent(value)])].join(
        '\n',
      ),
    ),
  ])
  return `${[heading, ...parts].join('\n\n')}\n`
}

/** Names come from others too, and must not look like further entries. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ')
const indent = (text: string) => text.replace(/^/gm, '    ')
