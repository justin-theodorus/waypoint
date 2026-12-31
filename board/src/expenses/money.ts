import { MAX_AMOUNT } from '@waypoint/core'

// The digits after the decimal point, from ISO 4217. Browsers disagree about some currencies, and
// everyone must read the same minor units as the same amount.
const CODES_BY_DIGITS = [
  [0, 'BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX VND VUV XAF XOF XPF'],
  [
    2,
    'AED AFN ALL AMD AOA ARS AUD AWG AZN BAM BBD BDT BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF ' +
      'CHF CNY COP CRC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ ' +
      'GYD HKD HNL HTG HUF IDR ILS INR IRR JMD KES KGS KHR KPW KYD KZT LAK LBP LKR LRD LSL MAD ' +
      'MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK ' +
      'PHP PKR PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL ' +
      'THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VED VES WST XCD XCG YER ZAR ZMW ZWG',
  ],
  [3, 'BHD IQD JOD KWD LYD OMR TND'],
] as const

const DEFAULT_DIGITS = 2
const DIGITS: ReadonlyMap<string, number> = new Map(
  CODES_BY_DIGITS.flatMap(([digits, codes]) => codes.split(' ').map((code) => [code, digits])),
)
const NAMES = new Intl.DisplayNames(undefined, { type: 'currency' })

/** Every currency that an expense can be in, by code. */
export const CURRENCIES: readonly string[] = [...DIGITS.keys()].toSorted()

const digitsOf = (currency: string) => DIGITS.get(currency) ?? DEFAULT_DIGITS

export function currencyName(currency: string): string {
  const name = NAMES.of(currency)
  return name && name !== currency ? `${currency}, ${name}` : currency
}

/** Minor units as people write them, such as €12.50 or ¥1,200. */
export function formatMoney(amount: number, currency: string): string {
  const digits = digitsOf(currency)
  const format = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return format.format(amount / 10 ** digits)
}

/** Minor units as they are typed, such as 12.50. */
export function amountText(amount: number, currency: string): string {
  const digits = digitsOf(currency)
  if (digits === 0) return String(amount)
  const text = String(amount).padStart(digits + 1, '0')
  return `${text.slice(0, -digits)}.${text.slice(-digits)}`
}

/**
 * The minor units that someone typed, or null if it is not an amount in this currency.
 *
 * A comma is a decimal point too. Separators between thousands are refused, because 1,200 could
 * mean either.
 */
export function parseAmount(text: string, currency: string): number | null {
  const typed = text.trim()
  const [, whole, fraction = ''] = /^(\d+)(?:[.,](\d+))?$/.exec(typed) ?? []
  const digits = digitsOf(currency)
  if (whole === undefined || fraction.length > digits || /,\d{3}$/.test(typed)) return null
  const amount = Number(whole + fraction.padEnd(digits, '0'))
  return amount <= MAX_AMOUNT ? amount : null
}

/** What to type as an amount in this currency. */
export function explainAmount(currency: string): string {
  if (digitsOf(currency) === 0) return `Enter a whole amount above zero, such as 1200.`
  const example = `1200.${'50'.padEnd(digitsOf(currency), '0')}`
  return `Enter an amount above zero, such as ${example}, without separators between thousands.`
}
