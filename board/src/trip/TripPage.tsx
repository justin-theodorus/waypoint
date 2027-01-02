import { ArrowLeft, UserPlus } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { ApiError, deleteTrip, type Role, type User } from '@/api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Expenses } from '@/expenses/Expenses'
import { History } from '@/history/History'
import { MAX_OPERATIONS } from '@/limits'
import { lookForUpdate } from '@/lookForUpdate'
import { TripMap } from '@/map/TripMap'
import { NotAcceptedChanges } from '@/not-accepted/NotAcceptedChanges'
import { StorageWarning } from '@/offline/StorageWarning'
import { PeopleList } from '@/presence/PeopleList'
import { PresenceContext } from '@/presence/PresenceContext'
import { usePlaceFinder } from '@/presence/usePlaceFinder'
import { Sharing } from '@/sharing/Sharing'
import { Board } from '@/trip/Board'
import { ChangeLimit } from '@/trip/ChangeLimit'
import { ConnectionIndicator } from '@/trip/ConnectionIndicator'
import { ReadOnlyBoard } from '@/trip/ReadOnlyBoard'
import { TripHeader } from '@/trip/TripHeader'
import { hasUnsent, type TripState } from '@/trip/TripSync'
import { useMemberNames } from '@/trip/useMemberNames'
import { useTripSync } from '@/trip/useTripSync'

interface Props {
  user: User
  signIns: number
  /** Whether changes to some other trip cannot be sent now. */
  hasUnsentElsewhere: boolean
  onSignedOut: () => void
}

export function TripPage(props: Props) {
  const { tripId = '' } = useParams()
  return <OpenTrip key={tripId} tripId={tripId} {...props} />
}

function OpenTrip({
  tripId,
  user,
  signIns,
  hasUnsentElsewhere,
  onSignedOut,
}: Props & { tripId: string }) {
  const { sync, state } = useTripSync(tripId, user.id, signIns)
  const finder = usePlaceFinder(sync.presence)
  const { status, connection, trip, role, operationCount, isUpdateNeeded } = state
  const isEditor = canEdit(role)
  const canChange = isEditor && operationCount < MAX_OPERATIONS
  const isUsable = status === 'open' || status === 'signed-out'
  // The names are saved only for a trip whose role is.
  const canAskForNames = connection !== 'offline' && role !== null
  const names = useMemberNames(tripId, user.id, canAskForNames)
  const [isSharing, setIsSharing] = useState(false)
  const [isMapOpened, setIsMapOpened] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    if (status === 'signed-out') onSignedOut()
  }, [status, onSignedOut])

  useEffect(() => {
    if (isUpdateNeeded) lookForUpdate()
  }, [isUpdateNeeded])

  async function deleteForEveryone() {
    try {
      await deleteTrip(tripId)
      await navigate('/')
    } catch (error) {
      if (error instanceof ApiError && error.isSignedOut) onSignedOut()
      else throw error
    }
  }

  return (
    <div data-wide className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <Button asChild variant="link" className="px-0">
          <Link to="/">
            <ArrowLeft />
            Your trips
          </Link>
        </Button>
        {isUsable && <ConnectionIndicator status={connection} />}
      </div>
      <NotAcceptedChanges userId={user.id} tripId={tripId} />
      <Notice state={state} />
      {(hasUnsent(state) || hasUnsentElsewhere) && <StorageWarning />}
      {trip && isUsable && (
        <PresenceContext value={{ presence: sync.presence, finder, nameOf: names.nameOf }}>
          <div className="flex items-start justify-between gap-4">
            <TripHeader
              trip={trip}
              sync={sync}
              canEdit={canChange}
              onDelete={role === 'owner' ? deleteForEveryone : null}
            />
            {role === 'owner' && (
              <Button
                variant="outline"
                aria-expanded={isSharing}
                onClick={() => setIsSharing(!isSharing)}
              >
                <UserPlus />
                Share
              </Button>
            )}
          </div>
          {connection !== 'offline' && <PeopleList trip={trip} userId={user.id} />}
          {role === 'viewer' && (
            <p className="text-sm text-muted-foreground">
              You can follow this trip, but not change it.
            </p>
          )}
          {isSharing && role === 'owner' && (
            <Sharing
              key={signIns}
              tripId={tripId}
              isConnected={connection !== 'offline'}
              onSignedOut={onSignedOut}
            />
          )}
          {isEditor && <ChangeLimit operationCount={operationCount} isOwner={role === 'owner'} />}
          <Tabs
            defaultValue="plan"
            className="gap-4"
            onValueChange={(tab) => tab === 'map' && setIsMapOpened(true)}
          >
            <TabsList>
              <TabsTrigger value="plan">Plan</TabsTrigger>
              <TabsTrigger value="map">Map</TabsTrigger>
              <TabsTrigger value="expenses">Expenses</TabsTrigger>
              <TabsTrigger value="history">History</TabsTrigger>
            </TabsList>
            <TripTab value="plan">
              {canChange ? (
                <Board trip={trip} sync={sync} userId={user.id} nameOf={names.nameOf} />
              ) : (
                <ReadOnlyBoard trip={trip} userId={user.id} nameOf={names.nameOf} />
              )}
            </TripTab>
            <TripTab value="map">
              {isMapOpened && (
                <TripMap
                  trip={trip}
                  sync={sync}
                  userId={user.id}
                  nameOf={names.nameOf}
                  canEdit={canChange}
                />
              )}
            </TripTab>
            <TripTab value="expenses">
              <Expenses
                trip={trip}
                sync={sync}
                userId={user.id}
                names={names}
                canEdit={canChange}
              />
            </TripTab>
            {/* Not a TripTab, so that it is read only when someone looks at it. */}
            <TabsContent value="history" tabIndex={undefined}>
              <History
                trip={trip}
                tripId={tripId}
                sync={sync}
                connection={connection}
                userId={user.id}
                canEdit={canChange}
                nameOf={names.nameOf}
                onSignedOut={onSignedOut}
              />
            </TabsContent>
          </Tabs>
        </PresenceContext>
      )}
    </div>
  )
}

/**
 * One part of a trip. It stays there while another is shown, with its Undo and what was typed.
 *
 * It has parts to focus, so it does not take the focus as a whole.
 */
function TripTab({ value, children }: { value: string; children: ReactNode }) {
  return (
    <TabsContent
      value={value}
      forceMount
      tabIndex={undefined}
      className="data-[state=inactive]:hidden"
    >
      {children}
    </TabsContent>
  )
}

const canEdit = (role: Role | null) => role === 'owner' || role === 'editor'

function Notice({ state }: { state: TripState }) {
  const message = explain(state)
  return (
    <>
      {state.isLastChangeUnsaved && (
        <Alert variant="destructive">
          <AlertTitle>
            Your last change could not be saved in this browser, so it is not on the trip.
          </AlertTitle>
        </Alert>
      )}
      {state.isUpdateNeeded && (
        <Alert>
          <AlertTitle>
            Reload the page and update Waypoint to see the latest changes to this trip.
          </AlertTitle>
          <AlertDescription>
            Others use a newer version, whose changes this one cannot read. What you change still
            reaches them.
          </AlertDescription>
        </Alert>
      )}
      {message && (
        <Alert>
          <AlertTitle>{message}</AlertTitle>
        </Alert>
      )}
    </>
  )
}

function explain({ status, connection, trip, role, isUpdateNeeded }: TripState): string | null {
  switch (status) {
    case 'open':
      if (connection === 'offline') {
        if (!trip)
          return 'This trip is not saved in this browser yet. It opens when you are online.'
        return canEdit(role)
          ? 'You are offline. Your changes are saved in this browser and sent when you are back online.'
          : 'You are offline. You see the trip as it was when you were last online.'
      }
      return trip || isUpdateNeeded ? null : 'Opening the trip.'
    case 'signed-out':
      return trip ? null : 'This trip is not saved in this browser yet. Sign in to open it.'
    case 'no-access':
      return 'This trip does not exist, or you are not a member of it.'
    case 'unreadable':
      return 'This trip cannot be shown. Reload the page to try again.'
    case 'outdated':
      return 'A newer version of Waypoint has been used in this browser. Reload the page and update to open this trip. Your changes are still saved.'
    case 'no-storage':
      return 'This browser does not let Waypoint save the trip. Free up some space or leave private browsing, then reload the page.'
  }
}
