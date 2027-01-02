import { ApiError, type User } from '@/api'
import { MAX_DISPLAY_NAME_LENGTH } from '@/limits'

const NOT_ALLOWED = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u
/** Without letters and a symbol that fonts draw as nothing. */
const VISIBLE = /(?![\u115f\u1160\u2800\u3164\uffa0])[\p{L}\p{N}\p{P}\p{S}]/u

/** What others see of someone who chose no display name. The server has the same rule. */
export const nameFromEmail = ({ email }: User): string => email.slice(0, email.lastIndexOf('@'))

/** What someone typed as their display name, or null for none. Throws an ApiError if it is not one. */
export function readDisplayName(typed: string): string | null {
  const name = typed.trim()
  if (!name) return null
  // The server refuses the same, in users.py, but does not say why in words for the user.
  if (Array.from(name).length > MAX_DISPLAY_NAME_LENGTH) {
    throw new ApiError(`A name can have at most ${MAX_DISPLAY_NAME_LENGTH} characters.`)
  }
  if (NOT_ALLOWED.test(name)) {
    throw new ApiError(
      'This name has hidden characters that are not allowed, such as a line break or one that turns the direction of the text. Type it instead of pasting it.',
    )
  }
  if (!VISIBLE.test(name)) throw new ApiError('This name has nothing that others could see.')
  return name
}
