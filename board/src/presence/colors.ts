/** Dark enough for white text. */
const COLORS = [
  { text: 'text-sky-700', fill: 'fill-sky-700', label: 'after:bg-sky-700', ring: 'ring-sky-700' },
  {
    text: 'text-rose-700',
    fill: 'fill-rose-700',
    label: 'after:bg-rose-700',
    ring: 'ring-rose-700',
  },
  {
    text: 'text-emerald-700',
    fill: 'fill-emerald-700',
    label: 'after:bg-emerald-700',
    ring: 'ring-emerald-700',
  },
  {
    text: 'text-violet-700',
    fill: 'fill-violet-700',
    label: 'after:bg-violet-700',
    ring: 'ring-violet-700',
  },
  {
    text: 'text-amber-800',
    fill: 'fill-amber-800',
    label: 'after:bg-amber-800',
    ring: 'ring-amber-800',
  },
  {
    text: 'text-fuchsia-700',
    fill: 'fill-fuchsia-700',
    label: 'after:bg-fuchsia-700',
    ring: 'ring-fuchsia-700',
  },
] as const

/** The same for everyone who sees this user. */
export function colorOf(userId: string): (typeof COLORS)[number] {
  // User IDs are random and hexadecimal.
  return COLORS[parseInt(userId.slice(-6), 16) % COLORS.length] ?? COLORS[0]
}
