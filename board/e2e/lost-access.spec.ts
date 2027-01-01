import { readFile } from 'node:fs/promises'
import type { Browser, Page } from '@playwright/test'
import {
  changeSavedCopy,
  countNames,
  countOperations,
  countSaved,
  goBackToVersion,
  saveEmptyList,
} from './saved-copy.ts'
import type { RunningServer } from './server.ts'
import { replicaOf, SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  addStop,
  changeRole,
  connection,
  createTrip,
  day,
  deleteDay,
  deleteStop,
  editor,
  memberUrl,
  moveStop,
  newEmail,
  openBrowser,
  openStop,
  save,
  savedTripCount,
  signIn,
  stopsInIdeas,
  stopsOn,
  voteButton,
} from './trips.ts'

const NO_ACCESS = 'This trip does not exist, or you are not a member of it.'

/** Ada owns the trip and Grace is an editor. Both have it open. */
async function openWithEditor(browser: Browser, server: RunningServer) {
  const ada = await openBrowser(browser, server, newEmail())
  const email = newEmail()
  const grace = await openBrowser(browser, server, email)
  const tripId = await createTrip(ada, 'Lisbon')
  await server.addMember(tripId, email, 'editor')
  const link = await SyncLink.of(grace.context())
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  return { ada, grace, email, tripId, link }
}

async function removeMember(owner: Page, tripId: string, email: string) {
  const response = await owner.request.delete(await memberUrl(owner, tripId, email))
  expect(response.ok()).toBe(true)
}

const notAccepted = (page: Page) =>
  page.getByRole('list', { name: 'Changes that were not accepted' })
const alert = (page: Page, text: string) => page.getByRole('alert').filter({ hasText: text })

async function discard(page: Page) {
  await page.getByRole('button', { name: 'Discard' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Discard' }).click()
}

async function readExport(page: Page): Promise<{ name: string; text: string }> {
  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save as a file' }).click()
  const download = await downloading
  return { name: download.suggestedFilename(), text: await readFile(await download.path(), 'utf8') }
}

test('someone made a viewer while offline keeps the trip and is told what was not accepted', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')
  const retired = replicaOf(link.sent()[0])

  await link.cut()
  await expect(connection(grace)).toHaveText('Offline')
  await addStop(grace, 2, 'Sintra')
  await openStop(grace, 'Alfama')
  await editor(grace).getByLabel('Notes').fill('Bring water\nand a hat')
  await save(grace)
  await expect(editor(grace)).toHaveCount(0)
  await deleteStop(grace, 'Alfama')
  await deleteDay(grace, 3)
  await expect(day(grace, 3)).toHaveCount(0)
  await changeRole(ada, tripId, email, 'viewer')
  await addStop(ada, 1, 'Belém')
  link.restore()

  await expect(alert(grace, '4 changes you made to Lisbon were not accepted')).toBeVisible()
  await expect(notAccepted(grace).getByRole('listitem')).toContainText([
    'Added Sintra to Day 2',
    'Changed the notes of AlfamaBring water\nand a hat',
    'Deleted Alfama',
    'Deleted Day 3',
  ])
  await expect(grace.getByText('You can follow this trip, but not change it.')).toBeVisible()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Belém'])
  await expect(stopsOn(grace, 2)).toHaveCount(0)
  await expect(day(grace, 3)).toBeVisible()
  await expect(grace.getByLabel('New stop on day 1')).toHaveCount(0)

  const { name, text } = await readExport(grace)
  expect(name).toBe('Lisbon - changes not accepted.txt')
  expect(text).toMatch(
    /^4 changes to Lisbon not accepted\n\nThis happens when you can no longer change a trip .+\n\n.+\nAdded Sintra to Day 2\n\n.+\nChanged the notes of Alfama\n {4}Bring water\n {4}and a hat\n\n.+\nDeleted Alfama\n\n.+\nDeleted Day 3\n$/,
  )

  // The copy stays when there is no network, and the list until it is discarded.
  await link.cut()
  await grace.reload()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Belém'])
  await expect(notAccepted(grace).getByRole('listitem')).toHaveCount(4)
  await discard(grace)
  await expect(notAccepted(grace)).toHaveCount(0)
  await grace.reload()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Belém'])
  await expect(notAccepted(grace)).toHaveCount(0)

  link.clear()
  link.restore()
  await expect(connection(grace)).toHaveText('Online')
  await changeRole(ada, tripId, email, 'editor')
  await addStop(grace, 2, 'Sintra again')
  await addStop(ada, 2, 'Cascais')
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Belém'])
    await expect(stopsOn(page, 2)).toHaveCount(2)
  }
  await expect(stopsOn(grace, 2)).toHaveText(await stopsOn(ada, 2).allTextContents())
  await expect.poll(link.sent).toHaveLength(2)
  expect(replicaOf(link.sent()[0])).not.toBe(retired)
})

test('votes and moves to and from Ideas that were not accepted are put into words', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')
  await link.cut()
  await addIdea(grace, 'Sintra')
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(voteButton(grace, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(voteButton(grace, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'false')
  await moveStop(grace, 'Alfama', 'ArrowLeft')
  await expect(stopsInIdeas(grace)).toHaveCount(2)
  await moveStop(grace, 'Sintra', 'ArrowRight')
  await expect(stopsOn(grace, 1)).toHaveText(['Sintra'])
  await changeRole(ada, tripId, email, 'viewer')
  link.restore()

  await expect(alert(grace, '5 changes you made to Lisbon were not accepted')).toBeVisible()
  await expect(notAccepted(grace).getByRole('listitem')).toContainText([
    'Added Sintra to Ideas',
    'Voted yes on Sintra',
    'Took back the vote on Sintra',
    'Moved Alfama to Ideas',
    'Moved Sintra to Day 1',
  ])
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await expect(stopsInIdeas(grace)).toHaveCount(0)
})

test('someone made a viewer keeps the trip if the connection is lost right after that', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')
  await link.cut()
  await addStop(grace, 1, 'Sintra')
  await changeRole(ada, tripId, email, 'viewer')

  link.cutsAfterErrors = true
  link.restore()

  await expect(alert(grace, '1 change you made to Lisbon was not accepted')).toBeVisible()
  await expect(connection(grace)).toHaveText('Offline')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await grace.reload()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
})

test('someone removed while offline is told in every tab, and their copy is deleted', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')
  const retired = replicaOf(link.sent()[0])
  const other = await grace.context().newPage()
  await other.goto(`/trips/${tripId}`)
  await expect(connection(other)).toHaveText('Online')
  const tabs = [grace, other]

  await link.cut()
  for (const page of tabs) await expect(connection(page)).toHaveText('Offline')
  await addStop(grace, 1, 'First tab')
  await expect(stopsOn(other, 1)).toHaveText(['Alfama', 'First tab'])
  await addStop(other, 1, 'Second tab')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'First tab', 'Second tab'])
  await removeMember(ada, tripId, email)
  // Without a network, the copy is still there.
  await grace.reload()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'First tab', 'Second tab'])
  link.restore()

  for (const page of tabs) {
    await expect(alert(page, '2 changes you made to Lisbon were not accepted')).toBeVisible()
    await expect(notAccepted(page).getByRole('listitem')).toContainText([
      'Added First tab to Day 1',
      'Added Second tab to Day 1',
    ])
    await expect(alert(page, NO_ACCESS)).toBeVisible()
    await expect(day(page, 1)).toHaveCount(0)
  }
  expect(await countSaved(grace, tripId)).toBe(0)
  expect((await readExport(other)).text).toContain('Added Second tab to Day 1')

  await grace.reload()
  await expect(alert(grace, NO_ACCESS)).toBeVisible()
  await expect(notAccepted(grace).getByRole('listitem')).toHaveCount(2)
  await grace.getByRole('link', { name: 'Your trips' }).click()
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  await expect(notAccepted(grace).getByRole('listitem')).toHaveCount(2)
  await discard(grace)
  for (const page of tabs) await expect(notAccepted(page)).toHaveCount(0)

  link.clear()
  await server.addMember(tripId, email, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await addStop(grace, 1, 'Back again')
  for (const page of [ada, grace])
    await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Back again'])
  await expect.poll(link.sent).toHaveLength(2)
  expect(replicaOf(link.sent()[0])).not.toBe(retired)
})

test('a removed member who opens only the list of trips loses the copy and hears of changes', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  const otherId = await createTrip(ada, 'Porto')
  await server.addMember(otherId, email, 'editor')
  await grace.goto(`/trips/${otherId}`)
  await expect(connection(grace)).toHaveText('Online')
  await link.cut()
  await addStop(grace, 1, 'Ribeira')
  await expect(stopsOn(grace, 1)).toHaveText(['Ribeira'])
  // Nothing is pending on the first trip.
  for (const each of [tripId, otherId]) {
    expect(await countSaved(grace, each)).toBeGreaterThan(0)
    await removeMember(ada, each, email)
  }

  link.restore()
  await grace.goto('/')

  await expect(alert(grace, '1 change you made to Porto was not accepted')).toBeVisible()
  await expect(notAccepted(grace).getByRole('listitem')).toContainText(['Added Ribeira to Day 1'])
  for (const each of [tripId, otherId]) await expect.poll(() => countSaved(grace, each)).toBe(0)
})

test('a removed member who only opens another trip loses the copy', async ({ browser, server }) => {
  const { ada, grace, email, tripId } = await openWithEditor(browser, server)
  const otherId = await createTrip(ada, 'Porto')
  await server.addMember(otherId, email, 'editor')
  await grace.goto('/join')
  expect(await countSaved(grace, tripId)).toBeGreaterThan(0)
  await removeMember(ada, tripId, email)

  await grace.goto(`/trips/${otherId}`)

  await expect(connection(grace)).toHaveText('Online')
  await expect.poll(() => countSaved(grace, tripId)).toBe(0)
  expect(await countSaved(grace, otherId)).toBeGreaterThan(0)
})

test('a member who is removed while online loses the copy at once', async ({ browser, server }) => {
  const { ada, grace, email, tripId } = await openWithEditor(browser, server)
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
  await expect(connection(grace)).toHaveText('Online')

  await expect.poll(() => countNames(grace, tripId)).toBe(1)

  await grace.route('**/api/trips', (route) => route.abort())
  await removeMember(ada, tripId, email)

  await expect(alert(grace, NO_ACCESS)).toBeVisible()
  await expect(day(grace, 1)).toHaveCount(0)
  await expect(notAccepted(grace)).toHaveCount(0)
  expect(await countSaved(grace, tripId)).toBe(0)
  // It is off the saved list too, although the server has not given a new one.
  await grace.getByRole('link', { name: 'Your trips' }).click()
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  await grace.reload()
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  expect(await countSaved(grace, tripId)).toBe(0)
})

test('copies stay unless the server says now that this user has no access', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  const otherId = await createTrip(ada, 'Porto')
  await server.addMember(otherId, email, 'editor')
  await grace.goto('/')
  await expect.poll(() => savedTripCount(grace)).toBe(2)
  await expect(grace.getByRole('link', { name: 'Porto' })).toBeVisible()
  const saved = [await countSaved(grace, tripId), await countSaved(grace, otherId)]
  const expectAllSaved = async () =>
    expect([await countSaved(grace, tripId), await countSaved(grace, otherId)]).toEqual(saved)

  // The list is the saved one, because the request for a new one fails.
  await saveEmptyList(grace)
  await grace.route('**/api/trips', (route) => route.abort())
  link.clear()
  await grace.reload()
  await expect(grace.getByText('as this browser last saw them')).toBeVisible()
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  await grace.waitForTimeout(500)
  expect(link.helloCount()).toBe(0)
  await expectAllSaved()

  // The session has expired, and meanwhile Grace was removed from one trip.
  await grace.unroute('**/api/trips')
  await removeMember(ada, tripId, email)
  await grace.context().clearCookies()
  await grace.reload()
  await expect(alert(grace, 'Your sign-in has expired')).toBeVisible()
  for (const each of [tripId, otherId]) {
    await grace.goto(`/trips/${each}`)
    await expect(connection(grace)).toHaveText('Offline')
    await expect(day(grace, 1)).toBeVisible()
  }
  await expectAllSaved()

  // Someone else signs in, who has no trips.
  const veraEmail = newEmail()
  await signIn(grace.context(), server, await server.createUser(veraEmail))
  await grace.goto('/')
  await expect(grace.getByText(`Signed in as ${veraEmail}`)).toBeVisible()
  await expect(grace.getByText('You have no trips yet')).toBeVisible()
  await grace.waitForTimeout(500)
  await expectAllSaved()

  // Now it is Grace again.
  await signIn(grace.context(), server, await server.createUser(email))
  await grace.goto('/')
  await expect(grace.getByRole('link', { name: 'Porto' })).toBeVisible()
  await expect(grace.getByRole('link', { name: 'Lisbon' })).toHaveCount(0)
  await expect.poll(() => countSaved(grace, tripId)).toBe(0)
  expect(await countSaved(grace, otherId)).toBeGreaterThan(0)
})

for (const version of [3, 4, 5, 6] as const) {
  test(`version ${version} of the database is upgraded with everything in it`, async ({
    browser,
    server,
  }) => {
    const { ada, grace, tripId, link } = await openWithEditor(browser, server)
    await addStop(grace, 1, 'Alfama')
    await expect(stopsOn(ada, 1)).toHaveText(['Alfama'])
    await expect(connection(grace)).toHaveText('Online')
    await link.cut()
    await addStop(grace, 1, 'Sintra')
    await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Sintra'])
    const replica = replicaOf(link.sent()[0])
    link.clear()
    // A page of the same site that does not open the database.
    await grace.goto('/api/me')
    await goBackToVersion(grace, version)
    const saved = await countSaved(grace, tripId)
    await grace.route('**/member-names', (route) => route.abort())

    await grace.route('**/api/trips', (route) => route.abort())
    await grace.goto(`/trips/${tripId}`)
    await expect(stopsOn(grace, 1)).toHaveText(['Alfama', 'Sintra'])
    expect(await countSaved(grace, tripId)).toBe(saved)
    if (version >= 4) {
      await grace.getByRole('link', { name: 'Your trips' }).click()
      await grace.getByRole('link', { name: 'Lisbon' }).click()
    }
    await grace.unroute('**/member-names')
    link.restore()

    await expect(connection(grace)).toHaveText('Online')
    await expect(stopsOn(ada, 1)).toHaveText(['Alfama', 'Sintra'])
    expect(replicaOf(link.sent()[0])).toBe(replica)
    await expect.poll(() => countNames(grace, tripId)).toBe(1)
  })
}

test('losing one trip does not stop another one from being saved', async ({ browser, server }) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  const otherId = await createTrip(ada, 'Porto')
  await server.addMember(otherId, email, 'editor')
  const other = await grace.context().newPage()
  await other.goto(`/trips/${otherId}`)
  await expect(connection(other)).toHaveText('Online')

  await removeMember(ada, tripId, email)
  await expect(alert(grace, NO_ACCESS)).toBeVisible()
  await ada.goto(`/trips/${otherId}`)
  const before = await countOperations(other, otherId, 'operations')
  await addStop(ada, 1, 'Ribeira')
  await expect(stopsOn(other, 1)).toHaveText(['Ribeira'])
  // It is shown before the new replica has caught up and saved it.
  await expect.poll(() => countOperations(other, otherId, 'operations')).toBeGreaterThan(before)
  await link.cut()
  await other.reload()

  await expect(stopsOn(other, 1)).toHaveText(['Ribeira'])
})

test('a change made in another tab while the copy is deleted does not bring it back', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId } = await openWithEditor(browser, server)
  // This tab hears nothing from the others, as if it were still busy.
  const other = await grace.context().newPage()
  await other.addInitScript('BroadcastChannel.prototype.addEventListener = () => undefined')
  await other.routeWebSocket('**/api/sync', (socket) => socket.close())
  await other.goto(`/trips/${tripId}`)
  await expect(day(other, 1)).toBeVisible()

  await removeMember(ada, tripId, email)
  await expect(alert(grace, NO_ACCESS)).toBeVisible()
  await addStop(other, 1, 'Too late')

  await expect(alert(other, 'could not be saved')).toBeVisible()
  expect(await countSaved(grace, tripId)).toBe(0)
})

test('the owner deletes a trip for everyone, also for someone who is offline', async ({
  browser,
  server,
}) => {
  const { ada, grace, tripId, link } = await openWithEditor(browser, server)
  const veraEmail = newEmail()
  const vera = await openBrowser(browser, server, veraEmail)
  await server.addMember(tripId, veraEmail, 'viewer')
  await vera.goto(`/trips/${tripId}`)
  await expect(day(vera, 1)).toBeVisible()
  await link.cut()
  await addStop(grace, 1, 'Alfama')
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
  await grace.getByRole('button', { name: 'Edit trip' }).click()
  await expect(editor(grace)).toBeVisible()
  await expect(editor(grace).getByRole('button', { name: 'Delete trip' })).toHaveCount(0)

  const confirmation = ada.getByRole('alertdialog', { name: 'Delete Lisbon?' })
  await ada.getByRole('button', { name: 'Edit trip' }).click()
  await ada.getByRole('button', { name: 'Delete trip' }).click()
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  await expect(confirmation).toHaveCount(0)
  await ada.getByRole('button', { name: 'Delete trip' }).click()
  await ada.route(`**/api/trips/${tripId}`, (route) => route.abort())
  await confirmation.getByRole('button', { name: 'Delete trip' }).click()
  await expect(confirmation.getByText('Waypoint cannot be reached')).toBeVisible()
  await expect(day(vera, 1)).toBeVisible()
  await ada.unroute(`**/api/trips/${tripId}`)
  await confirmation.getByRole('button', { name: 'Delete trip' }).click()

  await expect(ada.getByText('You have no trips yet')).toBeVisible()
  await expect(alert(vera, NO_ACCESS)).toBeVisible()
  await expect(day(vera, 1)).toHaveCount(0)
  link.restore()
  await expect(alert(grace, '1 change you made to Lisbon was not accepted')).toBeVisible()
  await expect(alert(grace, NO_ACCESS)).toBeVisible()
  for (const page of [ada, grace, vera]) {
    await expect.poll(() => countSaved(page, tripId)).toBe(0)
    await page.goto('/')
    await expect(page.getByText('You have no trips yet')).toBeVisible()
  }
})

test('every kind of change that was not accepted is put into plain words', async ({
  browser,
  server,
}) => {
  const { ada, grace, email, tripId, link } = await openWithEditor(browser, server)
  await addStop(ada, 1, 'Alfama')
  await addStop(ada, 2, 'Belém')
  await expect(stopsOn(grace, 2)).toHaveText(['Belém'])
  await expect(connection(grace)).toHaveText('Online')
  await link.cut()

  await changeSavedCopy(grace, tripId, (replica) => {
    let nowMs = Date.now()
    const at = () => ({ nowMs: (nowMs += 1) })
    const [first, second, third] = replica.trip().days.map(({ id }) => id)
    const alfama = replica.trip().days[0]?.stops[0]?.id
    const belem = replica.trip().days[1]?.stops[0]?.id
    if (!first || !second || !third || !alfama || !belem) throw new Error('the trip is not there')
    replica.setTripField('name', 'Portugal', at())
    replica.setTripField('destination', 'Porto', at())
    replica.setTripField('start_date', '2027-06-01', at())
    const fourth = replica.addDay({ after: third, ...at() }).id
    replica.moveDay(first, { after: second, ...at() })
    replica.deleteDay(third, at())
    replica.restoreDay(third, at())
    replica.addStop({ day: null, after: null, ...at() })
    const sintra = replica.addStop({ day: fourth, after: null, ...at() }).id
    replica.setStopField(sintra, 'name', 'Sintra', at())
    replica.setStopField(sintra, 'name', 'Sintra palace', at())
    replica.moveStop(sintra, { day: null, after: null, ...at() })
    replica.setStopField(alfama, 'time', '09:30', at())
    replica.setStopField(alfama, 'link', null, at())
    replica.setStopLocation(alfama, { latitudeE6: 38_711_000, longitudeE6: -9_130_000 }, at())
    replica.setVote(belem, true, at())
    replica.setVote(belem, false, at())
    replica.setVote(belem, null, at())
    replica.deleteStop(belem, at())
    replica.restoreStop(belem, at())
    const kim = replica.addTraveller('Kim', at()).id
    const joan = replica.addTraveller('Joan', at()).id
    replica.setTravellerName(kim, 'Kim B.', at())
    replica.setTravellerMember(kim, 'ab'.repeat(16), at())
    replica.setTravellerMember(kim, null, at())
    const dinner = { description: 'Dinner', amount: 4_550, currency: 'EUR', payer: kim }
    const expense = replica.addExpense(
      { ...dinner, split: { type: 'equal', travellers: [kim, joan] } },
      at(),
    ).id
    const shares = [
      { traveller: kim, amount: 1_550 },
      { traveller: joan, amount: 3_000 },
    ]
    replica.correctExpense(
      expense,
      { ...dinner, description: 'Late dinner', split: { type: 'exact', shares } },
      at(),
    )
    replica.deleteExpense(expense, at())
    replica.restoreExpense(expense, at())
    replica.deleteTraveller(joan, at())
    replica.restoreTraveller(joan, at())
  })
  await changeRole(ada, tripId, email, 'viewer')
  await grace.reload()
  await expect(stopsInIdeas(grace)).toHaveCount(2)
  link.restore()

  const euros = (amount: string) => `€${amount}`
  await expect(notAccepted(grace).getByRole('listitem')).toContainText([
    'Changed the name of the tripPortugal',
    'Changed the destinationPorto',
    'Changed the start dateJun 1, 2027',
    'Added a day as Day 4',
    'Moved Day 1 to Day 2',
    'Deleted Day 3',
    'Restored a deleted day as Day 3',
    'Added a stop to Ideas',
    'Added Sintra to the new Day 4',
    'Changed the name of SintraSintra palace',
    'Moved Sintra palace to Ideas',
    'Changed the time of Alfama09:30',
    'Removed the link of Alfama',
    'Changed the location of Alfama38.711, -9.13',
    'Voted yes on Belém',
    'Voted no on Belém',
    'Took back the vote on Belém',
    'Deleted Belém',
    'Restored Belém',
    'Added the traveller Kim',
    'Added the traveller Joan',
    'Changed the name of KimKim B.',
    'Linked Kim B. to a member',
    'Unlinked Kim B. from a member',
    `Added the expense Dinner${euros('45.50')}, paid by Kim B., split equally between Kim B. and Joan`,
    `Corrected the expense DinnerLate dinner: ${euros('45.50')}, paid by Kim B., split by exact amounts: Kim B. ${euros('15.50')} and Joan ${euros('30.00')}`,
    'Deleted the expense Late dinner',
    'Restored the expense Late dinner',
    'Removed Joan from the travellers',
    'Restored Joan to the travellers',
  ])
  await expect(alert(grace, '30 changes you made to Lisbon were not accepted')).toBeVisible()
  await expect(stopsOn(grace, 1)).toHaveText(['Alfama'])
})
