import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, getMe, type User } from '@/api'
import { noteUser, readUser, saveDisplayName, saveUser } from '@/offline/savedUser'
import {
  explainFailure,
  finishSigningOut,
  hasSignedOut,
  SIGN_INS,
  waitForSignOutHere,
} from '@/sign-in/signingOut'

export type Session =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  /** Begun in a page that was closed or in another tab. The page is loaded again after this. */
  | { status: 'signing-out'; problem: string | null }
  | {
      /** Whoever signed in last here. The server may be out of reach, or no longer know them. */
      status: 'known'
      user: User
      isExpired: boolean
      /** Goes up when they have signed in again, so that whatever had stopped starts again. */
      signIns: number
    }

type SetSession = (next: Session | ((now: Session) => Session)) => void
type Answer = { user: User } | { isSignedOut: true } | { isSignedOut: false; message: string }

/** Who uses this browser. Their trips open at once, while the server is asked. */
export function useSession() {
  const [session, setSession] = useState<Session>({ status: 'loading' })

  useEffect(() => {
    if (session.status !== 'loading') return
    void start(setSession)
  }, [session.status])

  const resume = useCallback((user: User) => setSession((now) => signedInAgain(now, user)), [])

  /** The session is over, or another tab has signed in or out. */
  const onSignedOut = useCallback(async () => {
    if (await hasSignedOut()) return
    const answer = await ask()
    if ('user' in answer) {
      void keep(noteUser(answer.user))
      resume(answer.user)
    } else if (!answer.isSignedOut || !(await finishIfBegun(setSession))) setSession(expired)
  }, [resume])

  // Every tab has the same session, which may now be someone else's.
  const otherTabs = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    const channel = new BroadcastChannel(SIGN_INS)
    otherTabs.current = channel
    channel.addEventListener('message', () => void onSignedOut())
    return () => channel.close()
  }, [onSignedOut])

  // A page that the browser had put to sleep may have missed that someone signed out.
  useEffect(() => {
    const reloadIfSignedOut = () => {
      if (document.visibilityState === 'visible') void hasSignedOut()
    }
    window.addEventListener('pageshow', reloadIfSignedOut)
    document.addEventListener('visibilitychange', reloadIfSignedOut)
    return () => {
      window.removeEventListener('pageshow', reloadIfSignedOut)
      document.removeEventListener('visibilitychange', reloadIfSignedOut)
    }
  }, [])

  const onSignedIn = useCallback(
    (user: User) => {
      void keep(saveUser(user))
      resume(user)
      // Another channel would also reach this tab, which would then connect twice.
      otherTabs.current?.postMessage(null)
    },
    [resume],
  )

  /** The server has said who the user is, perhaps with another display name. */
  const onUserRead = useCallback((user: User) => {
    saveDisplayName(user).catch((error: unknown) =>
      console.error('The name of the user could not be saved', error),
    )
    setSession((now) => (isNewNameOf(now, user) ? { ...now, user } : now))
  }, [])

  return {
    session,
    onSignedIn,
    onUserRead,
    onSignedOut: useCallback(() => void onSignedOut(), [onSignedOut]),
    retry: () => setSession({ status: 'loading' }),
  }
}

async function start(setSession: SetSession) {
  const saved = await readUser().catch((error: unknown) => {
    console.error('Who signed in last cannot be read', error)
    return null
  })
  if (saved?.isSigningOut) {
    await finish(saved, setSession)
    return
  }
  if (saved) setSession({ status: 'known', user: saved, isExpired: false, signIns: 0 })

  const answer = await ask()
  if ('user' in answer) {
    const { user } = answer
    if (user.id === saved?.id) return
    void keep(noteUser(user))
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

const isNewNameOf = (now: Session, { id, display_name }: User): boolean =>
  now.status === 'known' && now.user.id === id && now.user.display_name !== display_name

/** The session is over. Finish signing out if that is why. Returns whether it is. */
async function finishIfBegun(setSession: SetSession): Promise<boolean> {
  // One that was begun in this page is not taken over, because its user is told there how it went.
  await waitForSignOutHere()
  if (await hasSignedOut()) return true
  const user = await readUser().catch(() => null)
  if (!user?.isSigningOut) return false
  await finish(user, setSession)
  return true
}

async function finish(user: User, setSession: SetSession): Promise<void> {
  setSession({ status: 'signing-out', problem: null })
  try {
    // Otherwise they have gone on since, so they see their trips and can sign out again.
    if (!(await finishSigningOut(user))) setSession({ status: 'loading' })
  } catch (error) {
    console.error('Signing out could not be finished', error)
    setSession({ status: 'signing-out', problem: explainFailure(error) })
  }
}

const keep = (saving: Promise<void>): Promise<void> =>
  saving.catch((error: unknown) => console.error('Waypoint will not open without a network', error))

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
