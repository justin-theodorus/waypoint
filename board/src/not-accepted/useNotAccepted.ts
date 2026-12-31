import { useEffect, useState } from 'react'
import { onNotAccepted, readNotAccepted } from '@/not-accepted/notAccepted'
import type { NotAccepted } from '@/offline/database'

/** What was not accepted on each of the user's trips, whichever tab heard of it. */
export function useNotAccepted(userId: string): readonly NotAccepted[] {
  const [notAccepted, setNotAccepted] = useState<readonly NotAccepted[]>([])

  useEffect(() => {
    let isOver = false
    const stopListening = onNotAccepted(read)
    read()
    return () => {
      isOver = true
      stopListening()
    }

    function read() {
      readNotAccepted(userId)
        .then((found) => {
          if (!isOver) setNotAccepted(found)
        })
        .catch((error: unknown) =>
          console.error('The changes that were not accepted cannot be read', error),
        )
    }
  }, [userId])

  return notAccepted
}
