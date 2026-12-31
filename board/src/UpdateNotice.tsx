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
