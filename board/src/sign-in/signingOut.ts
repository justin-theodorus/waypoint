import { ApiError, endSession, type User } from '@/api'
import { SignedOutError } from '@/offline/database'
import {
  type Consent,
  countTripsWithLosses,
  deleteUser,
  noteSigningOut,
  readUser,
  saveUser,
} from '@/offline/savedUser'
import { saveAskedCode } from '@/sign-in/askedCode'

/** Tells every page in this browser that someone has signed in or out. */
export const SIGN_INS = 'waypoint.sign-ins'

const NOT_DELETED =
  'Your trips could not be deleted from this browser. Try again, or delete the data of this site in the settings of the browser.'

let signOutHere: Promise<unknown> = Promise.resolve()

/** Wait until a sign-out that was begun in this page has ended, whether or not it worked. */
export const waitForSignOutHere = (): Promise<unknown> => signOutHere

/** What to tell someone whose sign-out failed. */
export const explainFailure = (error: unknown): string =>
  error instanceof ApiError
    ? `${error.message} Nothing was deleted from this browser.`
    : NOT_DELETED

/**
 * End the session, and then delete everything of the user from this browser (ADR 0035).
 *
 * Returns null if every page is being loaded again. If changes to more trips than the user agreed to
 * would be lost, it returns their number, so that the user can be asked. Throws an ApiError if the
 * server did not answer. In both cases nothing was deleted, and this can be repeated.
 */
export function signOut(user: User, agreedCount: number): Promise<number | null> {
  const attempt = endAndDelete(user, agreedCount)
  signOutHere = attempt.catch(() => undefined)
  return attempt
}

async function endAndDelete(user: User, agreedCount: number): Promise<number | null> {
  try {
    const consent = await noteOrCount(user, agreedCount)
    if (typeof consent === 'object') return consent.tripsWithLosses
    // If someone else has signed in meanwhile, the session is theirs.
    if (consent !== 'someone-else') await endSessionOrStay(user)
    const isDone = await deleteAndTell(user.id, consent === 'not-noted' ? agreedCount : 0)
    return isDone ? null : await countTripsWithLosses(user.id)
  } catch (error) {
    // Another tab was faster.
    if (error instanceof SignedOutError) return null
    throw error
  }
}

/**
 * The same for a sign-out that was begun in a page that was closed, or in another tab. Returns false
 * if the user has made changes since.
 */
export async function finishSigningOut(user: User): Promise<boolean> {
  try {
    // If this fails, it has to be finished later, because nobody has decided to stay.
    await endSession()
    return await deleteAndTell(user.id)
  } catch (error) {
    if (error instanceof SignedOutError) return true
    throw error
  }
}

async function noteOrCount(user: User, agreedCount: number): Promise<Consent | 'not-noted'> {
  try {
    return await noteSigningOut(user, agreedCount)
  } catch (error) {
    if (error instanceof SignedOutError) throw error
    // The session has to end also if this browser saves nothing.
    console.error('Signing out cannot be finished if this page is closed', error)
    // Zero if it cannot be read, because then it is not deleted either.
    const tripsWithLosses = await countTripsWithLosses(user.id).catch(() => 0)
    return tripsWithLosses > agreedCount ? { tripsWithLosses } : 'not-noted'
  }
}

async function endSessionOrStay(user: User): Promise<void> {
  try {
    await endSession()
  } catch (error) {
    // They are told, and may go on. So it must not be finished without them later.
    await saveUser(user).catch((cause: unknown) => console.error('The note is still there', cause))
    throw error
  }
}

async function deleteAndTell(userId: string, agreedCount = 0): Promise<boolean> {
  // First, because nothing would finish this after the user is gone.
  saveAskedCode(null)
  if (!(await deleteUser(userId, agreedCount))) return false
  const channel = new BroadcastChannel(SIGN_INS)
  channel.postMessage(null)
  channel.close()
  // Loads this page again, as the others do.
  await hasSignedOut()
  return true
}

/** Whether a user has signed out since this page was loaded. Then it is being loaded again. */
export async function hasSignedOut(): Promise<boolean> {
  try {
    await readUser()
    return false
  } catch (error) {
    if (error instanceof SignedOutError) return true
    console.error('Who signed in last cannot be read', error)
    return false
  }
}
