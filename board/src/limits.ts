/** The longest name of a trip, a destination or a stop. For trips, the server enforces it too. */
export const MAX_TITLE_LENGTH = 100
export const MAX_NOTES_LENGTH = 5_000
export const MAX_LINK_LENGTH = 2_000
/** Ideas count too. */
export const MAX_STOPS = 500
/** The server enforces this too when a trip is created. */
export const MAX_DAYS = 60
/** Early enough that every day of the longest trip has a date, as on the server. */
export const LAST_START_DATE = '9999-11-01'
