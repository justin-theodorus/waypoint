/** Ask the browser never to delete what is saved here by itself. */
export async function requestPersistence(): Promise<void> {
  if (await isPersisted()) return
  // A refusal shows in StorageWarning, once there is something to lose.
  await navigator.storage?.persist().catch(() => false)
}

/** Whether the browser has promised to keep what is saved here. */
export async function isPersisted(): Promise<boolean> {
  // Browsers offer this only over HTTPS and on localhost.
  const storage: StorageManager | undefined = navigator.storage
  return (await storage?.persisted().catch(() => false)) ?? false
}

/** Whether Waypoint runs as an installed app and not in a browser tab. */
export const isInstalled = (): boolean =>
  matchMedia('(display-mode: standalone)').matches ||
  ('standalone' in navigator && navigator.standalone === true)

/**
 * Whether this is Safari, or another browser that is built on it, as all of them are on an iPhone.
 *
 * It deletes what a site has saved after seven days of use without a visit to that site.
 */
export const isSafari = (): boolean => navigator.vendor.startsWith('Apple')
