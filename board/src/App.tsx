import { useEffect } from 'react'
import { Navigate, Route, Routes, useMatch } from 'react-router'
import type { User } from '@/api'
import { LoadError } from '@/LoadError'
import { requestPersistence } from '@/offline/persistence'
import { JoinTrip } from '@/sharing/JoinTrip'
import { SignIn } from '@/sign-in/SignIn'
import { SignInAgain } from '@/sign-in/SignInAgain'
import { UnfinishedSignOut } from '@/sign-in/UnfinishedSignOut'
import { useSession } from '@/sign-in/useSession'
import { TripPage } from '@/trip/TripPage'
import { useCopyTrips } from '@/trip/useCopyTrips'
import { useForgetTrips } from '@/trip/useForgetTrips'
import { useSendPending } from '@/trip/useSendPending'
import { Trips } from '@/trips/Trips'
import { useTrips } from '@/trips/useTrips'
import { UpdateNotice } from '@/UpdateNotice'

const TRIP_PATH = '/trips/:tripId'

export function App() {
  const { session, onSignedIn, onSignedOut, onUserRead, retry } = useSession()

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-6 px-4 py-8 has-data-wide:max-w-none">
      <h1 className="text-2xl font-semibold tracking-tight">Waypoint</h1>
      <UpdateNotice />
      {session.status === 'failed' && <LoadError message={session.message} onRetry={retry} />}
      {session.status === 'signed-out' && <SignIn onSignedIn={onSignedIn} />}
      {session.status === 'signing-out' && (
        <UnfinishedSignOut problem={session.problem} onRetry={retry} />
      )}
      {session.status === 'known' && (
        <>
          {session.isExpired && <SignInAgain user={session.user} onSignedIn={onSignedIn} />}
          <KnownUser
            key={session.user.id}
            user={session.user}
            signIns={session.signIns}
            onSignedOut={onSignedOut}
            onUserRead={onUserRead}
          />
        </>
      )}
    </main>
  )
}

interface Props {
  user: User
  signIns: number
  onSignedOut: () => void
  onUserRead: (user: User) => void
}

function KnownUser({ user, signIns, onSignedOut, onUserRead }: Props) {
  const openTripId = useMatch(TRIP_PATH)?.params.tripId
  const list = useTrips({ userId: user.id, openTripId, signIns, onSignedOut, onUserRead })
  const hasUnsent = useSendPending(user.id, openTripId, signIns)
  useCopyTrips(user.id, list, openTripId, signIns)
  useForgetTrips(user.id, list, openTripId)
  useEffect(() => void requestPersistence(), [])

  return (
    <Routes>
      <Route path="/" element={<Trips user={user} list={list} hasUnsent={hasUnsent} />} />
      <Route
        path={TRIP_PATH}
        element={
          <TripPage
            user={user}
            signIns={signIns}
            hasUnsentElsewhere={hasUnsent}
            onSignedOut={onSignedOut}
          />
        }
      />
      <Route path="/join" element={<JoinTrip key={signIns} onSignedOut={onSignedOut} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
