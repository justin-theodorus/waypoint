import type { Page } from '@playwright/test'
import { centre, drag, mouseOf } from './pointers.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  connection,
  createTrip,
  day,
  deleteStop,
  memberUrl,
  moveStop,
  newEmail,
  openBrowser,
  openSharedTrip,
  stopsInIdeas,
  stopsOn,
  voteButton,
} from './trips.ts'

const tally = (page: Page, stop: string) =>
  page.getByRole('button', { name: `Who voted on ${stop}` })

/** Open the tally of a stop, check who voted yes and no, and close it. */
async function expectVoters(page: Page, stop: string, expected: { yes?: string[]; no?: string[] }) {
  await tally(page, stop).click()
  const votes = page.getByRole('dialog', { name: `Votes on ${stop}` })
  await expect(votes).toBeVisible()
  for (const [label, names] of [
    ['Yes', expected.yes ?? []],
    ['No', expected.no ?? []],
  ] as const) {
    const voters = votes.getByRole('list', { name: label }).getByRole('listitem')
    await expect(voters).toHaveText(names)
  }
  await page.keyboard.press('Escape')
  await expect(votes).toHaveCount(0)
}

const nameIn = (email: string) => email.split('@')[0] ?? ''

/** An owner and another member who both have a trip open, with one stop in Ideas. */
async function openTripWithIdea(
  [ada, adaEmail]: [Page, string],
  [grace, graceEmail]: [Page, string],
  addMember: (tripId: string) => Promise<void>,
) {
  const tripId = await createTrip(ada)
  await addMember(tripId)
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await expect(day(page, 1)).toBeVisible()
  }
  await addIdea(ada, 'Sintra')
  for (const page of [ada, grace]) await expect(stopsInIdeas(page)).toHaveText(['Sintra'])
  return { tripId, adaName: nameIn(adaEmail), graceName: nameIn(graceEmail) }
}

test('editors vote, change their vote and take it back, and all see who voted', async ({
  browser,
  server,
}) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  const { adaName, graceName } = await openTripWithIdea(
    [ada, adaEmail],
    [grace, graceEmail],
    (tripId) => server.addMember(tripId, graceEmail, 'editor'),
  )
  await expect(tally(ada, 'Sintra')).toHaveCount(0)

  await voteButton(ada, 'yes', 'Sintra').click()
  await expect(voteButton(ada, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await voteButton(grace, 'no', 'Sintra').click()
  for (const page of [ada, grace]) {
    await expect(tally(page, 'Sintra')).toHaveText('1 yes, 1 no')
  }
  await expectVoters(ada, 'Sintra', { yes: ['You'], no: [graceName] })
  await expectVoters(grace, 'Sintra', { yes: [adaName], no: ['You'] })

  await voteButton(grace, 'yes', 'Sintra').click()
  for (const page of [ada, grace]) {
    await expect(tally(page, 'Sintra')).toHaveText('2 yes, 0 no')
  }
  await expectVoters(ada, 'Sintra', { yes: ['You', graceName] })
  await expectVoters(grace, 'Sintra', { yes: ['You', adaName] })
  await expect(voteButton(grace, 'no', 'Sintra')).toHaveAttribute('aria-pressed', 'false')

  await voteButton(ada, 'yes', 'Sintra').click()
  for (const page of [ada, grace]) {
    await expect(tally(page, 'Sintra')).toHaveText('1 yes, 0 no')
  }
  await expect(voteButton(ada, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'false')
  await expectVoters(ada, 'Sintra', { yes: [graceName] })
  await voteButton(grace, 'yes', 'Sintra').click()
  for (const page of [ada, grace]) await expect(tally(page, 'Sintra')).toHaveCount(0)
})

test('a stop keeps its votes when it is scheduled and moved back', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addIdea(ada, 'Sintra')
  await voteButton(ada, 'yes', 'Sintra').click()
  await voteButton(grace, 'no', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 1 no')

  await drag(ada, mouseOf(ada), 'Sintra', await centre(day(ada, 2)))
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveCount(0)
    await expect(stopsOn(page, 2)).toHaveText(['Sintra1 yes, 1 no'])
  }
  // Voting goes on after that.
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('2 yes, 0 no')

  await moveStop(ada, 'Sintra', 'ArrowLeft', 'ArrowLeft')
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Sintra2 yes, 0 no'])
  }
  await moveStop(ada, 'Sintra', 'ArrowRight')
  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['Sintra2 yes, 0 no'])
  }
})

test('one user who votes from two browsers has one vote, and the later one counts', async ({
  browser,
  server,
}) => {
  const email = newEmail()
  const phone = await openBrowser(browser, server, email)
  const laptop = await openBrowser(browser, server, email)
  const tripId = await createTrip(phone)
  for (const page of [phone, laptop]) {
    await page.goto(`/trips/${tripId}`)
    await expect(connection(page)).toHaveText('Online')
  }
  await addIdea(phone, 'Sintra')
  await expect(stopsInIdeas(laptop)).toHaveText(['Sintra'])

  await voteButton(phone, 'yes', 'Sintra').click()
  await expect(voteButton(laptop, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await expect(tally(laptop, 'Sintra')).toHaveText('1 yes, 0 no')
  await voteButton(laptop, 'no', 'Sintra').click()
  for (const page of [phone, laptop]) {
    await expect(tally(page, 'Sintra')).toHaveText('0 yes, 1 no')
    await expect(voteButton(page, 'yes', 'Sintra')).toHaveAttribute('aria-pressed', 'false')
    await expect(voteButton(page, 'no', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  }

  // Now neither knows of the vote of the other.
  for (const page of [phone, laptop]) {
    await page.context().setOffline(true)
    await expect(connection(page)).toHaveText('Offline')
  }
  await voteButton(laptop, 'yes', 'Sintra').click()
  await expect(tally(laptop, 'Sintra')).toHaveText('1 yes, 0 no')
  await voteButton(phone, 'no', 'Sintra').click()
  await expect(tally(phone, 'Sintra')).toHaveCount(0)
  // The later change arrives first.
  for (const page of [phone, laptop]) {
    await page.context().setOffline(false)
    await expect(connection(page)).toHaveText('Online')
  }
  await expect(tally(laptop, 'Sintra')).toHaveCount(0)
  // By now the phone has the vote from the laptop, too.
  await addIdea(laptop, 'Alfama')
  await expect(stopsInIdeas(phone)).toHaveText(['Sintra', 'Alfama'])
})

test('votes made offline survive a reload and count once back online', async ({
  browser,
  server,
}) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  const link = await SyncLink.of(ada.context())
  const { adaName, graceName } = await openTripWithIdea(
    [ada, adaEmail],
    [grace, graceEmail],
    (tripId) => server.addMember(tripId, graceEmail, 'editor'),
  )
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  await expectVoters(ada, 'Sintra', { yes: [graceName] })

  await link.cut()
  await ada.route('**/member-names', (route) => route.abort())
  await expect(connection(ada)).toHaveText('Offline')
  await voteButton(ada, 'no', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 1 no')
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(grace, 'Sintra')).toHaveCount(0)
  await ada.reload()

  await expect(connection(ada)).toHaveText('Offline')
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 1 no')
  await expect(voteButton(ada, 'no', 'Sintra')).toHaveAttribute('aria-pressed', 'true')
  await expectVoters(ada, 'Sintra', { yes: [graceName], no: ['You'] })
  link.restore()

  await expect(connection(ada)).toHaveText('Online')
  for (const page of [ada, grace]) {
    await expect(tally(page, 'Sintra')).toHaveText('0 yes, 1 no')
  }
  await expectVoters(grace, 'Sintra', { no: [adaName] })
})

test('a viewer sees who voted but cannot vote', async ({ browser, server }) => {
  const [adaEmail, viewerEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const viewer = await openBrowser(browser, server, viewerEmail)
  const { adaName } = await openTripWithIdea([ada, adaEmail], [viewer, viewerEmail], (tripId) =>
    server.addMember(tripId, viewerEmail, 'viewer'),
  )

  await voteButton(ada, 'yes', 'Sintra').click()

  await expect(tally(viewer, 'Sintra')).toHaveText('1 yes, 0 no')
  await expect(viewer.getByRole('button', { name: /^Vote/ })).toHaveCount(0)
  await expectVoters(viewer, 'Sintra', { yes: [adaName] })
  await moveStop(ada, 'Sintra', 'ArrowRight')
  await expect(stopsOn(viewer, 1)).toHaveText(['Sintra1 yes, 0 no'])
})

test('someone who joins later is named, and their vote stays when they are removed', async ({
  browser,
  server,
}) => {
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, newEmail())
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await ada.goto(`/trips/${tripId}`)
  await addIdea(ada, 'Sintra')
  await expect(connection(ada)).toHaveText('Online')

  await ada.route('**/member-names', (route) => route.abort())
  await server.addMember(tripId, graceEmail, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  // Until Ada's board has heard who that is, it does not say that they have left.
  await expectVoters(ada, 'Sintra', { yes: ['Member'] })
  await ada.unroute('**/member-names')
  await ada.reload()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  await expectVoters(ada, 'Sintra', { yes: [nameIn(graceEmail)] })

  await ada.getByRole('button', { name: 'Share' }).click()
  await ada.getByRole('button', { name: `Remove ${graceEmail}` }).click()
  await ada.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(ada.getByText(graceEmail)).toHaveCount(0)
  await ada.reload()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  await expectVoters(ada, 'Sintra', { yes: ['Former member'] })
})

test('the board asks who someone unknown is, but only once', async ({ browser, server }) => {
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, newEmail())
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  let askedCount = 0
  ada.on('request', (request) => {
    if (request.url().endsWith('/member-names')) askedCount += 1
  })
  await ada.goto(`/trips/${tripId}`)
  await addIdea(ada, 'Sintra')
  await expect(connection(ada)).toHaveText('Online')
  await expect.poll(() => askedCount).toBe(1)

  await server.addMember(tripId, graceEmail, 'editor')
  await grace.goto(`/trips/${tripId}`)
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  await expectVoters(ada, 'Sintra', { yes: [nameIn(graceEmail)] })
  expect(askedCount).toBe(2)

  const response = await ada.request.delete(await memberUrl(ada, tripId, graceEmail))
  expect(response.ok()).toBe(true)
  askedCount = 0
  await ada.reload()
  await expect(connection(ada)).toHaveText('Online')
  await expectVoters(ada, 'Sintra', { yes: ['Former member'] })
  const afterFirst = askedCount
  expect(afterFirst).toBeLessThanOrEqual(2)
  await voteButton(ada, 'no', 'Sintra').click()
  await expectVoters(ada, 'Sintra', { yes: ['Former member'], no: ['You'] })
  await expectVoters(ada, 'Sintra', { yes: ['Former member'], no: ['You'] })
  expect(askedCount).toBe(afterFirst)
})

test('someone met while a request for the names fails is asked about after it', async ({
  browser,
  server,
}) => {
  const graceEmail = newEmail()
  const ada = await openBrowser(browser, server, newEmail())
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  let fail = () => {}
  const failing = new Promise<void>((resolve) => (fail = resolve))
  await ada.route(
    '**/member-names',
    async (route) => {
      await failing
      await route.abort()
    },
    { times: 1 },
  )
  await ada.goto(`/trips/${tripId}`)
  await addIdea(ada, 'Sintra')
  await expect(connection(ada)).toHaveText('Online')
  await grace.goto(`/trips/${tripId}`)
  await voteButton(grace, 'yes', 'Sintra').click()
  await expect(tally(ada, 'Sintra')).toHaveText('1 yes, 0 no')
  await expectVoters(ada, 'Sintra', { yes: ['Member'] })

  fail()

  await expectVoters(ada, 'Sintra', { yes: [nameIn(graceEmail)] })
})

test('every tab names the voters, also offline', async ({ browser, server }) => {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  const link = await SyncLink.of(ada.context())
  const { tripId, graceName } = await openTripWithIdea([ada, adaEmail], [grace, graceEmail], (id) =>
    server.addMember(id, graceEmail, 'editor'),
  )
  const second = await ada.context().newPage()
  await second.goto(`/trips/${tripId}`)
  await voteButton(grace, 'yes', 'Sintra').click()
  for (const page of [ada, second]) {
    await expect(tally(page, 'Sintra')).toHaveText('1 yes, 0 no')
    await expectVoters(page, 'Sintra', { yes: [graceName] })
  }
  expect(link.openCount()).toBe(1)

  await link.cut()
  await ada.context().route('**/member-names', (route) => route.abort())
  const third = await ada.context().newPage()
  await third.goto(`/trips/${tripId}`)
  await second.reload()
  for (const page of [ada, second, third]) {
    await expect(connection(page)).toHaveText('Offline')
    await expectVoters(page, 'Sintra', { yes: [graceName] })
  }
})

test('a stop that is deleted and brought back still has its votes', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addIdea(ada, 'Sintra')
  await voteButton(ada, 'yes', 'Sintra').click()
  await expect(tally(grace, 'Sintra')).toHaveText('1 yes, 0 no')

  await deleteStop(ada, 'Sintra')
  await expect(stopsInIdeas(grace)).toHaveCount(0)
  await ada.getByRole('button', { name: 'Undo' }).click()

  for (const page of [ada, grace]) await expect(tally(page, 'Sintra')).toHaveText('1 yes, 0 no')
})
