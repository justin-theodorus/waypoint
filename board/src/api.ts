export interface User {
  id: string
  email: string
  /** What they chose for others to see. Missing if they chose nothing. */
  display_name?: string
}

export interface NewTrip {
  name: string
  destination: string
  /** A calendar date, such as 2027-05-01. */
  start_date: string
  day_count: number
}

export type InvitedRole = 'editor' | 'viewer'
export type Role = 'owner' | InvitedRole

export interface Trip extends NewTrip {
  id: string
  role: Role
}

export interface Member extends User {
  role: Role
}

/** What every member may know about the others. */
export interface MemberName {
  id: string
  name: string
}

export interface Invite {
  id: string
  role: InvitedRole
  /** A moment, such as 2027-05-01T12:00:00Z. */
  expires_at: string
}

export interface HistoryPage {
  /** Newest first. */
  operations: unknown[]
  has_older: boolean
  /** What was stored at the time. Only the newest page has it. */
  version_vector?: Record<string, number>
}

export interface MissingHistory {
  operations: unknown[]
  /** How many more there are, to be asked for next. */
  left_count: number
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

const UNAUTHORIZED = 401
/** So that a network without a way out does not keep someone waiting for minutes. */
const ANSWER_TIMEOUT_MS = 10_000
const INVALID_INPUT = 422
const NO_CONTENT = 204
const UNEXPECTED = 'Something went wrong. Try again.'

/** A failed request. The message can be shown to the user. */
export class ApiError extends Error {
  readonly isSignedOut: boolean

  constructor(message: string, status?: number) {
    super(message)
    this.isSignedOut = status === UNAUTHORIZED
  }
}

export const getMe = () => request<User>('/api/me')

/** Null removes it. It fails if someone else has signed in meanwhile. */
export const setDisplayName = (userId: string, name: string | null) =>
  request<User>(
    `/api/users/${userId}/display-name`,
    { display_name: name },
    'PUT',
    AbortSignal.timeout(ANSWER_TIMEOUT_MS),
  )

export const askForCode = (email: string) =>
  request<{ challenge: string }>('/api/sign-in/codes', { email })

export const enterCode = (challenge: string, code: string) =>
  request<User>('/api/sign-in', { challenge, code })

/** Also works when the session has ended already. */
export const endSession = () =>
  request<void>('/api/sign-in', undefined, 'DELETE', AbortSignal.timeout(ANSWER_TIMEOUT_MS))

export const getTrips = () => request<Trip[]>('/api/trips')

export const createTrip = (trip: NewTrip) => request<Trip>('/api/trips', trip)

export const deleteTrip = (tripId: string) =>
  request<void>(`/api/trips/${tripId}`, undefined, 'DELETE')

export const getMembers = (tripId: string) => request<Member[]>(`/api/trips/${tripId}/members`)

export const getMemberNames = (tripId: string) =>
  request<MemberName[]>(`/api/trips/${tripId}/member-names`)

/** The newest page, or the one before the operation with this ID as text. Also for viewers. */
export const getHistory = (tripId: string, before?: string) =>
  request<HistoryPage>(`/api/trips/${tripId}/history${before ? `?before=${before}` : ''}`)

/** What came after this version vector, or the first part of it, in no particular order. */
export const getMissingHistory = (tripId: string, versionVector: Record<string, number>) =>
  request<MissingHistory>(`/api/trips/${tripId}/history/missing`, { version_vector: versionVector })

export const changeRole = (tripId: string, memberId: string, role: InvitedRole) =>
  request<void>(`/api/trips/${tripId}/members/${memberId}`, { role }, 'PATCH')

export const removeMember = (tripId: string, memberId: string) =>
  request<void>(`/api/trips/${tripId}/members/${memberId}`, undefined, 'DELETE')

export const getInvites = (tripId: string) => request<Invite[]>(`/api/trips/${tripId}/invites`)

/** The token goes in the link, and cannot be read again later. */
export const createInvite = (tripId: string, role: InvitedRole, lifetimeSeconds: number) =>
  request<Invite & { token: string }>(`/api/trips/${tripId}/invites`, {
    role,
    lifetime_seconds: lifetimeSeconds,
  })

export const revokeInvite = (tripId: string, inviteId: string) =>
  request<void>(`/api/trips/${tripId}/invites/${inviteId}`, undefined, 'DELETE')

export const acceptInvite = (token: string) =>
  request<{ trip_id: string }>('/api/invites/accept', { token })

async function request<T>(
  path: string,
  body?: object,
  method?: Method,
  signal: AbortSignal | null = null,
): Promise<T> {
  const response = await send(path, body, method, signal)
  if (!response.ok) throw new ApiError(await explain(response), response.status)
  if (response.status === NO_CONTENT) return undefined as T
  try {
    return (await response.json()) as T
  } catch {
    throw new ApiError(UNEXPECTED)
  }
}

async function send(
  path: string,
  body?: object,
  method: Method = body ? 'POST' : 'GET',
  signal: AbortSignal | null = null,
): Promise<Response> {
  try {
    if (!body) return await fetch(path, { method, signal })
    return await fetch(path, {
      method,
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new ApiError('Waypoint cannot be reached. Check your connection and try again.')
  }
}

async function explain(response: Response): Promise<string> {
  if (response.status === INVALID_INPUT)
    return 'Something you entered is not valid. Check it and try again.'
  // A proxy or a crash may answer with something other than JSON.
  const body: unknown = await response.json().catch(() => null)
  if (body && typeof body === 'object' && 'detail' in body && typeof body.detail === 'string') {
    return body.detail
  }
  return UNEXPECTED
}
