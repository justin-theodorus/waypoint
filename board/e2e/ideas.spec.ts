import { announcement, centre, drag, fingerOn, mouseOf, pickUp } from './pointers.ts'
import { expect, test } from './test.ts'
import {
  addIdea,
  addStop,
  createTrip,
  day,
  deleteDay,
  handle,
  ideas,
  newEmail,
  openBrowser,
  openSharedTrip,
  stopsInIdeas,
  stopsOn,
} from './trips.ts'

test('stops are added to Ideas, dragged to a day and back', async ({ browser, server }) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const name of ['Sintra', 'Alfama', 'Belém']) await addIdea(ada, name)
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Sintra', 'Alfama', 'Belém'])
  }
  await addStop(ada, 1, 'Lunch')
  await expect(stopsOn(ada, 1)).toHaveText(['Lunch'])
  const mouse = mouseOf(ada)

  const lunch = await centre(stopsOn(ada, 1).first())
  await drag(ada, mouse, 'Alfama', { x: lunch.x, y: lunch.y - 10 })
  await expect(announcement(ada)).toHaveText('Dropped Alfama on day 1, position 1 of 2.')
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Sintra', 'Belém'])
    await expect(stopsOn(page, 1)).toHaveText(['Alfama', 'Lunch'])
  }

  const belem = await centre(stopsInIdeas(ada).nth(1))
  await pickUp(ada, mouse, 'Lunch')
  await mouse.move({ x: belem.x, y: belem.y - 10 })
  await expect(ideas(ada).getByTestId('landing')).toBeVisible()
  await mouse.up()
  await expect(announcement(ada)).toHaveText('Dropped Lunch in Ideas, position 2 of 3.')
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Sintra', 'Lunch', 'Belém'])
    await expect(stopsOn(page, 1)).toHaveText(['Alfama'])
  }

  // Ideas can be put in order, too.
  const last = await centre(stopsInIdeas(ada).nth(2))
  await drag(ada, mouse, 'Sintra', { x: last.x, y: last.bottom })
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Lunch', 'Belém', 'Sintra'])
  }
})

test('a stop is scheduled from the keyboard and moved back to Ideas', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  await addIdea(ada, 'Sintra')
  await addIdea(ada, 'Alfama')
  await addStop(ada, 1, 'Lunch')
  await expect(stopsOn(ada, 1)).toHaveText(['Lunch'])

  await handle(ada, 'Alfama').focus()
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toHaveText('Picked up Alfama. Ideas, position 2 of 2.')
  // Nothing is further to the left.
  await ada.keyboard.press('ArrowLeft')
  await ada.keyboard.press('ArrowRight')
  await expect(announcement(ada)).toHaveText('Day 1, position 2 of 2.')
  await ada.keyboard.press('Space')
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Sintra'])
    await expect(stopsOn(page, 1)).toHaveText(['Lunch', 'Alfama'])
  }
  await expect(handle(ada, 'Alfama')).toBeFocused()

  await ada.keyboard.press('Space')
  await ada.keyboard.press('ArrowLeft')
  await expect(announcement(ada)).toHaveText('Ideas, position 2 of 2.')
  await ada.keyboard.press('ArrowUp')
  await expect(ideas(ada).getByTestId('landing')).toBeVisible()
  await ada.keyboard.press('Space')
  await expect(announcement(ada)).toHaveText('Dropped Alfama in Ideas, position 1 of 2.')
  for (const page of [ada, grace]) {
    await expect(stopsInIdeas(page)).toHaveText(['Alfama', 'Sintra'])
    await expect(stopsOn(page, 1)).toHaveText(['Lunch'])
  }
  await expect(handle(ada, 'Alfama')).toBeFocused()

  await ada.keyboard.press('Space')
  await ada.keyboard.press('ArrowRight')
  await ada.keyboard.press('Escape')
  await expect(announcement(ada)).toHaveText('Alfama is back in Ideas, position 1 of 2.')
})

test('a stop is dragged from Ideas by touch', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail(), {
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1000, height: 900 },
  })
  await ada.goto(`/trips/${await createTrip(ada)}`)
  await addIdea(ada, 'Sintra')
  const finger = await fingerOn(ada)

  await drag(ada, finger, 'Sintra', await centre(day(ada, 1)))
  await expect(stopsOn(ada, 1)).toHaveText(['Sintra'])
  await expect(stopsInIdeas(ada)).toHaveCount(0)

  await drag(ada, finger, 'Sintra', await centre(ideas(ada)))
  await expect(stopsInIdeas(ada)).toHaveText(['Sintra'])
})

test('a stop dropped among those of a deleted day stays in Ideas when the day is back', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedTrip(browser, server)
  for (const name of ['First', 'Second']) await addStop(ada, 1, name)
  await addStop(ada, 2, 'Sintra')
  await expect(stopsOn(ada, 2)).toHaveText(['Sintra'])
  await deleteDay(ada, 1)
  await expect(stopsInIdeas(ada)).toHaveText(['First', 'Second'])

  await handle(ada, 'Sintra').focus()
  for (const key of ['Space', 'ArrowLeft', 'ArrowDown', 'Space']) await ada.keyboard.press(key)
  await expect(stopsInIdeas(ada)).toHaveText(['First', 'Sintra', 'Second'])
  await ada.getByRole('button', { name: 'Undo' }).click()

  for (const page of [ada, grace]) {
    await expect(stopsOn(page, 1)).toHaveText(['First', 'Second'])
    await expect(stopsInIdeas(page)).toHaveText(['Sintra'])
  }
})
