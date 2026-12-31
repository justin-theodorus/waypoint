/** Have UpdateNotice offer a new version if there is one, without waiting for the usual moment. */
export function lookForUpdate(): void {
  // Browsers offer it only over HTTPS and on localhost.
  const serviceWorker: ServiceWorkerContainer | undefined = navigator.serviceWorker
  serviceWorker
    ?.getRegistration()
    .then((registration) => registration?.update())
    .catch((error: unknown) => console.warn('Cannot look for a new version now', error))
}
