import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, getMe, type User } from '@/api'
import { readUser, saveUser } from '@/offline/savedUser'

export type Session =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  | {
      /** Whoever signed in last here. The server may be out of reach, or no longer know them. */
      status: 'known'
      user: User
      isExpired: boolean
      /** Goes up when they have signed in again, so that whatever had stopped starts again. */
      signIns: number
    }

const SIGN_INS = 'waypoint.sign-ins'

type Answer = { user: User } | { isSignedOut: true } | { isSignedOut: false; message: string }

/** Who uses this browser. Their trips open at once, while the server is asked. */
export function useSession() {
  const [session, setSession] = useState<Session>({ status: 'loading' })

  useEffect(() => {
    if (session.status !== 'loading') return
    void start(setSession)
  }, [session.status])

  const resume = useCallback((user: User) => {
    remember(user)
    setSession((now) => signedInAgain(now, user))
  }, [])

  /** The session is over, or another tab has signed in. */
  const onSignedOut = useCallback(async () => {
    const answer = await ask()
    if ('user' in answer) resume(answer.user)
    else setSession(expired)
  }, [resume])

  // Every tab has the same session, which may now be someone else's.
  const otherTabs = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    const channel = new BroadcastChannel(SIGN_INS)
    otherTabs.current = channel
    channel.addEventListener('message', () => void onSignedOut())
    return () => channel.close()
  }, [onSignedOut])

  const onSignedIn = useCallback(
    (user: User) => {
      resume(user)
      // Another channel would also reach this tab, which would then connect twice.
      otherTabs.current?.postMessage(null)
    },
    [resume],
  )

  return {
    session,
    onSignedIn,
    onSignedOut: useCallback(() => void onSignedOut(), [onSignedOut]),
    retry: () => setSession({ status: 'loading' }),
  }
}

async function start(setSession: (next: Session | ((now: Session) => Session)) => void) {
  const saved = await readUser().catch((error: unknown) => {
    console.error('Who signed in last cannot be read', error)
    return null
  })
  if (saved) setSession({ status: 'known', user: saved, isExpired: false, signIns: 0 })

  const answer = await ask()
  if ('user' in answer) {
    const { user } = answer
    if (user.id === saved?.id) return
    remember(user)
    setSession({ status: 'known', user, isExpired: false, signIns: 0 })
  } else if (answer.isSignedOut) {
    setSession(expired)
  } else if (!saved) {
    setSession({ status: 'failed', message: answer.message })
  }
}

const expired = (now: Session): Session =>
  now.status === 'known' ? { ...now, isExpired: true } : { status: 'signed-out' }

const signedInAgain = (now: Session, user: User): Session => ({
  status: 'known',
  user,
  isExpired: false,
  signIns: now.status === 'known' ? now.signIns + 1 : 0,
})

function remember(user: User): void {
  saveUser(user).catch((error: unknown) =>
    console.error('Waypoint will not open without a network', error),
  )
}

async function ask(): Promise<Answer> {
  try {
    return { user: await getMe() }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    return error.isSignedOut
      ? { isSignedOut: true }
      : { isSignedOut: false, message: error.message }
  }
}
