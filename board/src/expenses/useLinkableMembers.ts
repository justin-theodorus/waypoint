import { useEffect, useState } from 'react'
import { ApiError, type Role, type User } from '@/api'
import { getLinkableMembers, onlyYourself } from '@/expenses/linkableMembers'

/** The members to choose from, which are only the user until the others have arrived. */
export function useLinkableMembers(tripId: string, user: User, role: Role) {
  const [linkable, setLinkable] = useState(() => onlyYourself(user))
  const [hasFailed, setHasFailed] = useState(false)

  useEffect(() => {
    let isCurrent = true
    async function load() {
      try {
        const loaded = await getLinkableMembers(tripId, user, role)
        if (isCurrent) setLinkable(loaded)
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        // Also when signed out, which never takes away the copy of the trip in this browser.
        if (isCurrent) setHasFailed(true)
      }
    }
    void load()
    return () => {
      isCurrent = false
    }
  }, [tripId, user, role])

  return { ...linkable, hasFailed }
}
