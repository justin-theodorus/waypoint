export interface User {
  id: string
  email: string
}

export interface NewTrip {
  name: string
  destination: string
  /** A calendar date, such as 2027-05-01. */
  start_date: string
  day_count: number
}

export interface Trip extends NewTrip {
  id: string
  role: 'owner' | 'editor' | 'viewer'
}

const UNAUTHORIZED = 401
const INVALID_INPUT = 422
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

export const askForCode = (email: string) =>
  request<{ challenge: string }>('/api/sign-in/codes', { email })

export const enterCode = (challenge: string, code: string) =>
  request<User>('/api/sign-in', { challenge, code })

export const getTrips = () => request<Trip[]>('/api/trips')

export const createTrip = (trip: NewTrip) => request<Trip>('/api/trips', trip)

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await send(path, body)
  if (!response.ok) throw new ApiError(await explain(response), response.status)
  try {
    return (await response.json()) as T
  } catch {
    throw new ApiError(UNEXPECTED)
  }
}

async function send(path: string, body?: object): Promise<Response> {
  try {
    if (!body) return await fetch(path)
    return await fetch(path, {
      method: 'POST',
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
