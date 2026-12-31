import { useEffect, useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { isInstalled, isPersisted, isSafari } from '@/offline/persistence'

/** Says that the browser may delete pending operations, if it may. Show it only if there are any. */
export function StorageWarning() {
  const [isKept, setIsKept] = useState(true)
  useEffect(() => {
    void isPersisted().then(setIsKept)
  }, [])

  // Safari may delete them whatever it has promised.
  if (isSafari() && !isInstalled()) {
    return (
      <Warning title="This browser may delete the changes you have not sent yet.">
        It does so when you do not open Waypoint for some days. Go online in this tab to send them.
        After that, install Waypoint to work offline safely. On an iPhone or iPad, choose Add to
        Home Screen in the Share menu. On a Mac, choose Add to Dock in the File menu. The changes in
        this tab do not move to the installed app by themselves.
      </Warning>
    )
  }
  if (isKept) return null
  return (
    <Warning title="This browser may delete the changes you have not sent yet if it runs out of space.">
      Go online to send them.
      {!isInstalled() && ' To work offline more safely, install Waypoint from the browser menu.'}
    </Warning>
  )
}

function Warning({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Alert>
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}
