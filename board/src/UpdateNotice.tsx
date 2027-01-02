import { useEffect } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

/** Keeps the app available without a network, and offers a new version once it is downloaded. */
export function UpdateNotice() {
  const {
    needRefresh: [isReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW: (_url, registration) => registration && lookForUpdates(registration),
    onRegisterError: (error) => console.error('Waypoint will not open without a network', error),
  })

  useReloadOnUpdate()

  if (!isReady) return null
  return (
    <Alert>
      <AlertTitle>A new version of Waypoint is ready.</AlertTitle>
      <AlertDescription>
        Updating reloads every open tab. The changes you made are kept, but not text you are still
        typing.
      </AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={() => void updateServiceWorker()}>
          Update
        </Button>
      </AlertAction>
    </Alert>
  )
}

/**
 * The plugin misses tabs that are open since the first visit or in the background.
 *
 * A tab can be without a service worker although there is one, if it was loading when the first one
 * took over the others, or after a forced reload. So the one that is active then counts as its own.
 */
function useReloadOnUpdate(): void {
  useEffect(() => {
    // Browsers offer it only over HTTPS and on localhost.
    const serviceWorker: ServiceWorkerContainer | undefined = navigator.serviceWorker
    let ownWorker = serviceWorker?.controller ?? null
    const onChange = () => {
      const current = serviceWorker?.controller ?? null
      if (ownWorker && current !== ownWorker) location.reload()
      ownWorker = current
    }
    void serviceWorker?.ready.then(({ active }) => (ownWorker ??= active))
    serviceWorker?.addEventListener('controllerchange', onChange)
    return () => serviceWorker?.removeEventListener('controllerchange', onChange)
  }, [])
}

/** The browser looks only when a page loads, and an installed app can stay open for weeks. */
function lookForUpdates(registration: ServiceWorkerRegistration): void {
  const look = () => {
    if (document.visibilityState === 'visible' && navigator.onLine)
      registration.update().catch(() => {
        // There is no network after all. It looks again later.
      })
  }
  document.addEventListener('visibilitychange', look)
  window.addEventListener('online', look)
}
