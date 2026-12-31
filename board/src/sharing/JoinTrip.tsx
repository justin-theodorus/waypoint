import { useEffect, useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router'
import { acceptInvite, ApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { LoadError } from '@/LoadError'

interface Props {
  onSignedOut: () => void
}

type Joining =
  | { status: 'joining' }
  | { status: 'failed'; message: string }
  | { status: 'signed-out' }
  | { status: 'joined'; tripId: string }

/** Where an invite link leads. What follows the # in the address is its token (ADR 0015). */
export function JoinTrip({ onSignedOut }: Props) {
  const token = useLocation().hash.slice(1)
  return <Join key={token} token={token} onSignedOut={onSignedOut} />
}

function Join({ token, onSignedOut }: Props & { token: string }) {
  const [joining, setJoining] = useState<Joining>({ status: 'joining' })

  useEffect(() => {
    if (joining.status === 'joining') void join(token).then(setJoining)
    if (joining.status === 'signed-out') onSignedOut()
  }, [joining.status, token, onSignedOut])

  if (joining.status === 'joined') return <Navigate to={`/trips/${joining.tripId}`} replace />
  if (joining.status !== 'failed') return null
  return (
    <>
      <LoadError message={joining.message} onRetry={() => setJoining({ status: 'joining' })} />
      <Button asChild variant="link" className="self-start px-0">
        <Link to="/">Your trips</Link>
      </Button>
    </>
  )
}

async function join(token: string): Promise<Joining> {
  try {
    return { status: 'joined', tripId: (await acceptInvite(token)).trip_id }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error
    return error.isSignedOut
      ? { status: 'signed-out' }
      : { status: 'failed', message: error.message }
  }
}
