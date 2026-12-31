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

/** The plugin misses tabs that are open since the first visit or in the background. */
function useReloadOnUpdate(): void {
  useEffect(() => {
    // Browsers offer it only over HTTPS and on localhost.
    const serviceWorker: ServiceWorkerContainer | undefined = navigator.serviceWorker
    // The first one to take over this page is no update.
    let isControlled = Boolean(serviceWorker?.controller)
    const onChange = () => {
      if (isControlled) location.reload()
      isControlled = true
    }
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
