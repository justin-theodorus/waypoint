import { useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes } from 'react-router'
import { ApiError, getMe, type User } from '@/api'
import { LoadError } from '@/LoadError'
import { SignIn } from '@/sign-in/SignIn'
import { TripPage } from '@/trip/TripPage'
import { Trips } from '@/trips/Trips'

type Session =
  | { status: 'loading' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: User }

export function App() {
  const [session, setSession] = useState<Session>({ status: 'loading' })

  const signOut = useCallback(() => setSession({ status: 'signed-out' }), [])

  useEffect(() => {
    if (session.status !== 'loading') return
    void loadSession().then(setSession)
  }, [session.status])

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-6 px-4 py-8 has-data-wide:max-w-none">
      <h1 className="text-2xl font-semibold tracking-tight">Waypoint</h1>
      {session.status === 'failed' && (
        <LoadError message={session.message} onRetry={() => setSession({ status: 'loading' })} />
      )}
      {session.status === 'signed-out' && (
        <SignIn onSignedIn={(user) => setSession({ status: 'signed-in', user })} />
      )}
      {session.status === 'signed-in' && (
        <Routes>
          <Route path="/" element={<Trips user={session.user} onSignedOut={signOut} />} />
          <Route
            path="/trips/:tripId"
            element={<TripPage user={session.user} onSignedOut={signOut} />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      )}
    </main>
  )
}

async function loadSession(): Promise<Session> {
  try {
    return { status: 'signed-in', user: await getMe() }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    return error.isSignedOut
      ? { status: 'signed-out' }
      : { status: 'failed', message: error.message }
  }
}
