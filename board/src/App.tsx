import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useMatch } from 'react-router'
import type { User } from '@/api'
import { LoadError } from '@/LoadError'
import { requestPersistence } from '@/offline/persistence'
import { JoinTrip } from '@/sharing/JoinTrip'
import { SignIn } from '@/sign-in/SignIn'
import { SignInAgain } from '@/sign-in/SignInAgain'
import { useSession } from '@/sign-in/useSession'
import { TripPage } from '@/trip/TripPage'
import { useSaveTrips } from '@/trip/useSaveTrips'
import { useSendPending } from '@/trip/useSendPending'
import { Trips } from '@/trips/Trips'
import { UpdateNotice } from '@/UpdateNotice'

const TRIP_PATH = '/trips/:tripId'
const NO_TRIPS: readonly string[] = []

export function App() {
  const { session, onSignedIn, onSignedOut, retry } = useSession()

  return (
    <main className="mx-auto flex min-h-svh w-full max-w-2xl flex-col gap-6 px-4 py-8 has-data-wide:max-w-none">
      <h1 className="text-2xl font-semibold tracking-tight">Waypoint</h1>
      <UpdateNotice />
      {session.status === 'failed' && <LoadError message={session.message} onRetry={retry} />}
      {session.status === 'signed-out' && <SignIn onSignedIn={onSignedIn} />}
      {session.status === 'known' && (
        <>
          {session.isExpired && <SignInAgain user={session.user} onSignedIn={onSignedIn} />}
          <KnownUser
            key={session.user.id}
            user={session.user}
            signIns={session.signIns}
            onSignedOut={onSignedOut}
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
}

function KnownUser({ user, signIns, onSignedOut }: Props) {
  const [tripIds, setTripIds] = useState(NO_TRIPS)
  const hasUnsent = useSendPending(user.id, useMatch(TRIP_PATH)?.params.tripId, signIns)
  useSaveTrips(user.id, tripIds)
  useEffect(() => void requestPersistence(), [])
  const props = { user, signIns, onSignedOut }

  return (
    <Routes>
      <Route path="/" element={<Trips {...props} hasUnsent={hasUnsent} onLoaded={setTripIds} />} />
      <Route path={TRIP_PATH} element={<TripPage {...props} />} />
      <Route path="/join" element={<JoinTrip key={signIns} onSignedOut={onSignedOut} />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
