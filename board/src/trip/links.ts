/** Complete a web address that someone typed, or return null if it is not one. */
export function completeLink(text: string): string | null {
  const [, scheme = 'https://', rest = ''] = /^(https?:\/\/)?(.*)$/is.exec(text.trim()) ?? []
  const link = scheme.toLowerCase() + rest
  if (!URL.canParse(link)) return null
  const { hostname, username } = new URL(link)
  // Without these checks, mailto:ada@example.com would become a link to example.com.
  return hostname.includes('.') && !username ? link : null
}
