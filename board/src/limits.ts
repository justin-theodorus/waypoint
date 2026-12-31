/** The longest name of a trip, destination, stop or traveller. The server enforces it for trips. */
export const MAX_TITLE_LENGTH = 100
export const MAX_NOTES_LENGTH = 5_000
export const MAX_LINK_LENGTH = 2_000
export const MAX_DESCRIPTION_LENGTH = 200
/** The exact shares of twice as many still fit in one operation, so removed ones do too. */
export const MAX_TRAVELLERS = 100
/** Ideas count too. */
export const MAX_STOPS = 500
/** The server enforces this too when a trip is created. */
export const MAX_DAYS = 60
/** Early enough that every day of the longest trip has a date, as on the server. */
export const LAST_START_DATE = '9999-11-01'
