import { MAX_LINK_LENGTH } from '@/limits'

/** Complete a web address that someone typed, or return null if it is not one. */
export function completeLink(text: string): string | null {
  const [, scheme = 'https://', rest = ''] = /^(https?:\/\/)?(.*)$/is.exec(text.trim()) ?? []
  const link = scheme.toLowerCase() + rest
  if (link.length > MAX_LINK_LENGTH || !URL.canParse(link)) return null
  const { hostname, username, password } = new URL(link)
  // Without these checks, mailto:ada@example.com would become a link to example.com.
  return hostname.includes('.') && !username && !password ? link : null
}

/** The site a link leads to. The rest of a link can be made to look like another site. */
export function linkSite(link: string): string {
  return URL.canParse(link) ? new URL(link).hostname : link
}
