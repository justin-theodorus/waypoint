/** The longest name of a trip, destination, stop or traveller. The server enforces it for trips. */
export const MAX_TITLE_LENGTH = 100
/** In characters, and not in units of UTF-16. The server enforces it too. */
export const MAX_DISPLAY_NAME_LENGTH = 40
export const MAX_NOTES_LENGTH = 5_000
export const MAX_LINK_LENGTH = 2_000
export const MAX_DESCRIPTION_LENGTH = 200
/** The exact shares of twice as many still fit in one operation, so removed ones do too. */
export const MAX_TRAVELLERS = 100
/** Ideas count too. */
export const MAX_STOPS = 500
/**
 * Every change is one or more operations, also a deletion. The server takes 25,000, so that five
 * people who were offline can still send 1,000 each once the board has stopped (ADR 0034).
 */
export const MAX_OPERATIONS = 20_000
/** The server enforces this too when a trip is created. */
export const MAX_DAYS = 60
/** Early enough that every day of the longest trip has a date, as on the server. */
export const LAST_START_DATE = '9999-11-01'
