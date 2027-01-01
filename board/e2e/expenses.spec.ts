import type { Browser, Page } from '@playwright/test'
import type { RunningServer } from './server.ts'
import { SyncLink } from './sync-link.ts'
import { expect, test } from './test.ts'
import {
  changeRole,
  connection,
  createTrip,
  editor,
  KEPT_IN_HISTORY,
  nameIn,
  newEmail,
  openBrowser,
  openSharedTrip,
  save,
} from './trips.ts'

const travellers = (page: Page) =>
  page.getByRole('list', { name: 'All travellers' }).getByRole('listitem')
const expenses = (page: Page) =>
  page.getByRole('list', { name: 'All expenses' }).getByRole('listitem')
const balances = (page: Page, currency: string) =>
  page.getByRole('list', { name: `Balances in ${currency}` }).getByRole('listitem')
const payments = (page: Page, currency: string) =>
  page.getByRole('list', { name: `Settle up in ${currency}` }).getByRole('listitem')

const openExpenses = (page: Page) => page.getByRole('tab', { name: 'Expenses' }).click()

async function addTravellers(page: Page, ...names: string[]) {
  for (const [index, name] of names.entries()) {
    await page.getByLabel('New traveller').fill(name)
    await page.keyboard.press('Enter')
    await expect(travellers(page)).toHaveCount(index + 1)
  }
}

/** Two editors who have the expenses of the same trip open. */
async function openSharedExpenses(browser: Browser, server: RunningServer, ...names: string[]) {
  const pages = await openSharedTrip(browser, server)
  for (const page of pages) await openExpenses(page)
  await addTravellers(pages[0], ...names)
  await expect(travellers(pages[1])).toHaveText(names)
  return pages
}

/** An owner who has the expenses of a new trip open. */
async function openOwnExpenses(browser: Browser, server: RunningServer, ...names: string[]) {
  const page = await openBrowser(browser, server, newEmail())
  await page.goto(`/trips/${await createTrip(page)}`)
  await openExpenses(page)
  await addTravellers(page, ...names)
  return page
}

interface Paid {
  what: string
  amount: string
  currency: string
  by: string
}

async function fillExpense(page: Page, { what, amount, currency, by }: Paid) {
  await page.getByRole('button', { name: 'Add an expense' }).click()
  await page.getByLabel('What was it for?').fill(what)
  await page.getByLabel('Amount', { exact: true }).fill(amount)
  await page.getByLabel('Currency').selectOption(currency)
  await page.getByLabel('Paid by').selectOption(by)
}

async function addExpense(page: Page, paid: Paid) {
  await fillExpense(page, paid)
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

const openExpense = (page: Page, name: string) =>
  expenses(page).getByRole('button', { name, exact: true }).click()

const dinner = { what: 'Dinner', amount: '10', currency: 'EUR', by: 'Ada' }

const memberOptions = (page: Page) => page.getByLabel('Member').getByRole('option')

/** An owner and an editor who have the expenses of the same trip open, with their names. */
async function openWithNames(browser: Browser, server: RunningServer) {
  const [adaEmail, graceEmail] = [newEmail(), newEmail()]
  const ada = await openBrowser(browser, server, adaEmail)
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await openExpenses(page)
  }
  return { ada, grace, adaEmail, adaName: nameIn(adaEmail) }
}

/** Link a traveller to a member, from the list of travellers. */
async function linkTraveller(page: Page, traveller: string, member: string) {
  await travellers(page).getByRole('button', { name: traveller, exact: true }).click()
  await page.getByLabel('Member').selectOption(member)
  await save(page)
  await expect(editor(page)).toHaveCount(0)
}

test('travellers are added, renamed and linked to members', async ({ browser, server }) => {
  const { ada, grace, adaEmail, adaName } = await openWithNames(browser, server)
  await expect(ada.getByRole('button', { name: 'Add an expense' })).toBeDisabled()
  await addTravellers(ada, 'Adah', 'Grace')
  await expect(travellers(grace)).toHaveText(['Adah', 'Grace'])

  // Grace is an editor, and can link others too.
  await grace.getByRole('button', { name: 'Adah' }).click()
  await expect(memberOptions(grace)).toHaveText(['Not a member', 'You', adaName])
  await grace.getByLabel('Name').fill('Ada')
  await grace.getByLabel('Member').selectOption(adaName)
  await save(grace)
  await expect(grace.getByRole('button', { name: 'Ada' })).toBeFocused()
  await expect(travellers(grace)).toHaveText([`Ada${adaName}`, 'Grace'])
  await expect(travellers(ada)).toHaveText(['Ada (you)', 'Grace'])

  // Two travellers can be linked to one member, for example a parent who pays for a child.
  await linkTraveller(ada, 'Grace', 'You')
  await expect(travellers(ada)).toHaveText(['Ada (you)', 'Grace (you)'])
  await linkTraveller(ada, 'Grace (you)', 'Not a member')
  await expect(travellers(ada)).toHaveText(['Ada (you)', 'Grace'])
  // Their name is the part of their email before the @, and the rest stays with the owner.
  await expect(grace.getByText(adaEmail)).toHaveCount(0)
})

test('an editor links travellers to members offline', async ({ browser, server }) => {
  const { ada, grace, adaName } = await openWithNames(browser, server)
  await addTravellers(ada, 'Ada')
  await travellers(grace).getByRole('button', { name: 'Ada' }).click()
  await expect(memberOptions(grace)).toHaveCount(3)
  await grace.keyboard.press('Escape')
  const link = await SyncLink.of(grace.context())
  await grace.context().route('**/member-names', (route) => route.abort())
  await grace.reload()
  await openExpenses(grace)
  await link.cut()
  await expect(connection(grace)).toHaveText('Offline')

  await linkTraveller(grace, 'Ada', adaName)
  await expect(travellers(grace)).toHaveText([`Ada${adaName}`])
  link.restore()

  await expect(travellers(ada)).toHaveText(['Ada (you)'])
})

test('travellers with the same name can be told apart', async ({ browser, server }) => {
  const ada = await openOwnExpenses(browser, server, 'Sam', 'Sam', 'Sam (2)')

  await expect(travellers(ada)).toHaveText(['Sam', 'Sam (2)', 'Sam (2) (2)'])
  await fillExpense(ada, { ...dinner, by: 'Sam (2)' })
  await ada.getByRole('checkbox', { name: 'Sam (2) (2)' }).click()
  await save(ada)
  await expect(balances(ada, 'EUR')).toHaveText(['Sam owes €5.00', 'Sam (2) is owed €5.00'])
})

test('an equal split gives everyone the same balances', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace', 'Linus')

  await addExpense(ada, dinner)

  await expect(ada.getByRole('button', { name: 'Add an expense' })).toBeFocused()
  for (const page of [ada, grace]) {
    await expect(expenses(page)).toHaveText([
      /^Dinner\s*Paid by Ada, split equally between Ada, Grace, and Linus\s*€10.00$/,
    ])
    // Ada was added first, so she carries the leftover cent.
    await expect(balances(page, 'EUR')).toHaveText([
      'Ada is owed €6.66',
      'Grace owes €3.33',
      'Linus owes €3.33',
    ])
    await expect(payments(page, 'EUR')).toContainText([
      'Grace pays Ada €3.33',
      'Linus pays Ada €3.33',
    ])
  }
})

test('exact amounts must add up', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace', 'Linus')
  await fillExpense(ada, dinner)
  await ada.getByLabel('Split').selectOption('By exact amounts')

  await ada.getByLabel('Grace').fill('6,50')
  const problem = editor(ada).getByRole('status')
  await expect(problem).toHaveText('The shares add up to €6.50, which is €3.50 too little.')
  await save(ada)
  await expect(ada.getByLabel('Ada', { exact: true })).toBeFocused()
  await ada.getByLabel('Linus').fill('4')
  await expect(problem).toHaveText('The shares add up to €10.50, which is €0.50 too much.')
  await ada.getByLabel('Linus').fill('3.505')
  await expect(problem).toContainText('such as 1200.50')
  await save(ada)
  await expect(ada.getByLabel('Linus')).toBeFocused()
  await ada.getByLabel('Linus').fill('3.50')
  await expect(problem).toHaveText('')
  await save(ada)

  for (const page of [ada, grace]) {
    await expect(expenses(page)).toContainText(['Grace €6.50 and Linus €3.50'])
    await expect(balances(page, 'EUR')).toHaveText([
      'Ada is owed €10.00',
      'Grace owes €6.50',
      'Linus owes €3.50',
    ])
  }
})

test('an equal split needs someone in it', async ({ browser, server }) => {
  const ada = await openOwnExpenses(browser, server, 'Ada', 'Grace')
  await fillExpense(ada, dinner)
  await ada.getByRole('checkbox', { name: 'Ada' }).click()
  await ada.getByRole('checkbox', { name: 'Grace' }).click()

  await expect(editor(ada).getByRole('status')).toHaveText('Choose at least one traveller.')
  await save(ada)
  await expect(ada.getByRole('checkbox', { name: 'Ada' })).toBeFocused()
  await ada.keyboard.press('Space')
  await save(ada)

  await expect(expenses(ada)).toContainText(['Paid by Ada for Ada'])
  await expect(balances(ada, 'EUR')).toHaveText(['Ada is settled up'])
})

test('each currency has its own minor unit and balances', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await fillExpense(ada, { what: 'Ramen', amount: '2400.50', currency: 'JPY', by: 'Grace' })
  await save(ada)
  const amount = ada.getByLabel('Amount', { exact: true })
  await expect(amount).toBeFocused()
  await expect(ada.getByRole('alert').filter({ hasText: 'Enter a whole amount' })).toBeVisible()
  await amount.fill('2401')
  await save(ada)
  await expect(editor(ada)).toHaveCount(0)

  await addExpense(ada, { what: 'Taxi', amount: '12,5', currency: 'EUR', by: 'Ada' })
  await addExpense(ada, { what: 'Dates', amount: '1.234', currency: 'KWD', by: 'Ada' })

  for (const page of [ada, grace]) {
    await expect(expenses(page)).toContainText([/KWD\s1\.234$/, '€12.50', '¥2,401'])
    await expect(balances(page, 'JPY')).toHaveText(['Ada owes ¥1,201', 'Grace is owed ¥1,201'])
    await expect(balances(page, 'EUR')).toHaveText(['Ada is owed €6.25', 'Grace owes €6.25'])
    await expect(balances(page, 'KWD')).toHaveText([
      /^Ada is owed KWD\s0\.617$/,
      /^Grace owes KWD\s0\.617$/,
    ])
  }

  await openExpense(ada, 'Ramen')
  await expect(amount).toHaveValue('2401')
  await ada.keyboard.press('Escape')
  await openExpense(ada, 'Taxi')
  await expect(amount).toHaveValue('12.50')
})

test('an unclear or impossible amount is refused', async ({ browser, server }) => {
  const ada = await openOwnExpenses(browser, server, 'Ada', 'Grace')
  await fillExpense(ada, dinner)
  const amount = ada.getByLabel('Amount', { exact: true })
  for (const wrong of ['1,200', '1,200.50', '0', '-5', 'ten', '10000000000.01']) {
    await amount.fill(wrong)
    await save(ada)
    await expect(amount).toBeFocused()
    await expect(amount).toHaveAttribute('aria-invalid', 'true')
  }
  // In dinars, which have three decimal places, this could mean two amounts.
  await ada.getByLabel('Currency').selectOption('KWD')
  await amount.fill('1,200')
  await save(ada)
  await expect(amount).toBeFocused()
  await ada.getByLabel('Currency').selectOption('EUR')
  await amount.fill('10000000000')
  await save(ada)
  await expect(expenses(ada)).toContainText(['€10,000,000,000.00'])
})

test('an expense without a description is still recognisable', async ({ browser, server }) => {
  const ada = await openOwnExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, { ...dinner, what: ' ' })

  await expect(expenses(ada)).toHaveText([
    /^Unnamed expense\s*Paid by Ada, split equally between Ada and Grace\s*€10.00$/,
  ])
  await openExpense(ada, 'Unnamed expense')
  await ada.getByLabel('What was it for?').fill('Lunch')
  await save(ada)
  await expect(expenses(ada)).toContainText(['Lunch'])
})

test('a suggested payment is recorded as a repayment', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace', 'Linus')
  await addExpense(ada, { ...dinner, amount: '30' })

  await grace.getByRole('button', { name: 'Record: Grace pays Ada €10.00' }).click()
  await expect(grace.getByLabel('Amount', { exact: true })).toHaveValue('10.00')
  await save(grace)

  for (const page of [ada, grace]) {
    await expect(expenses(page)).toHaveText([
      /^Repayment\s*Paid by Grace for Ada\s*€10.00$/,
      /^Dinner/,
    ])
    await expect(balances(page, 'EUR')).toHaveText([
      'Ada is owed €10.00',
      'Grace is settled up',
      'Linus owes €10.00',
    ])
    await expect(payments(page, 'EUR')).toContainText(['Linus pays Ada €10.00'])
  }

  await ada.getByRole('button', { name: 'Record a repayment' }).click()
  await ada.getByLabel('From').selectOption('Linus')
  await expect(ada.getByLabel('To', { exact: true }).getByRole('option')).toHaveText([
    'Choose a traveller',
    'Ada',
    'Grace',
  ])
  await ada.getByLabel('To', { exact: true }).selectOption('Ada')
  await ada.getByLabel('Amount', { exact: true }).fill('4')
  await expect(ada.getByLabel('Currency')).toHaveValue('EUR')
  await save(ada)
  await expect(balances(grace, 'EUR')).toContainText(['Ada is owed €6.00', '', 'Linus owes €6.00'])
})

test('a deleted expense comes back with Undo', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, dinner)
  await expect(expenses(grace)).toHaveCount(1)

  await openExpense(ada, 'Dinner')
  await editor(ada).getByRole('button', { name: 'Delete expense' }).click()
  const undo = ada.getByRole('button', { name: 'Undo' })
  await expect(undo).toBeFocused()
  await expect(ada.getByText('Deleted Dinner, €10.00.')).toBeVisible()
  await expect(ada.getByText(KEPT_IN_HISTORY)).toBeVisible()
  for (const page of [ada, grace]) {
    await expect(page.getByText('No expenses yet.')).toBeVisible()
    await expect(balances(page, 'EUR')).toHaveCount(0)
  }
  // It is still there after a look at the plan.
  await ada.getByRole('tab', { name: 'Plan' }).click()
  await expect(ada.getByRole('region', { name: 'Day 1' })).toBeVisible()
  await expect(undo).toHaveCount(0)
  await openExpenses(ada)
  await undo.click()

  await expect(ada.getByRole('button', { name: 'Dinner' })).toBeFocused()
  await expect(undo).toHaveCount(0)
  for (const page of [ada, grace]) {
    await expect(balances(page, 'EUR')).toHaveText(['Ada is owed €5.00', 'Grace owes €5.00'])
  }
})

test('a removed traveller can still settle what they owe', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, dinner)
  await travellers(ada).getByRole('button', { name: 'Grace' }).click()
  await editor(ada).getByRole('button', { name: 'Remove traveller' }).click()
  await expect(ada.getByRole('button', { name: 'Undo' })).toBeFocused()

  for (const page of [ada, grace]) {
    await expect(travellers(page)).toHaveText(['Ada'])
    await expect(balances(page, 'EUR')).toHaveText([
      'Ada is owed €5.00',
      'Grace (removed) owes €5.00',
    ])
  }
  await grace.getByRole('button', { name: 'Record: Grace (removed) pays Ada €5.00' }).click()
  await save(grace)
  await expect(balances(ada, 'EUR')).toHaveText([
    'Ada is settled up',
    'Grace (removed) is settled up',
  ])

  // A new expense is not for them, and an old one still is.
  await ada.getByRole('button', { name: 'Add an expense' }).click()
  await expect(editor(ada).getByRole('checkbox')).toHaveCount(1)
  await ada.keyboard.press('Escape')
  await openExpense(ada, 'Dinner')
  await expect(editor(ada).getByRole('checkbox', { name: 'Grace (removed)' })).toBeChecked()
  await ada.keyboard.press('Escape')

  await ada.getByRole('button', { name: 'Undo' }).click()
  await expect(travellers(grace)).toHaveText(['Ada', 'Grace'])
})

test('viewers see expenses but cannot change them', async ({ browser, server }) => {
  const ada = await openBrowser(browser, server, newEmail())
  const graceEmail = newEmail()
  const grace = await openBrowser(browser, server, graceEmail)
  const tripId = await createTrip(ada)
  await server.addMember(tripId, graceEmail, 'editor')
  for (const page of [ada, grace]) {
    await page.goto(`/trips/${tripId}`)
    await openExpenses(page)
  }
  await addTravellers(ada, 'Ada', 'Linus')
  await addExpense(ada, dinner)
  await openExpense(grace, 'Dinner')
  await expect(editor(grace)).toBeVisible()

  await changeRole(ada, tripId, graceEmail, 'viewer')

  await expect(grace.getByText('You can follow this trip, but not change it.')).toBeVisible()
  await expect(editor(grace)).toHaveCount(0)
  const panel = grace.getByRole('tabpanel', { name: 'Expenses' })
  await expect(expenses(grace)).toContainText(['Dinner'])
  await expect(balances(grace, 'EUR')).toHaveText(['Ada is owed €5.00', 'Linus owes €5.00'])
  await expect(payments(grace, 'EUR')).toHaveText(['Linus pays Ada €5.00'])
  await expect(travellers(grace)).toHaveText(['Ada', 'Linus'])
  await expect(panel.getByRole('button')).toHaveCount(0)
  await expect(panel.getByRole('textbox')).toHaveCount(0)

  await addExpense(ada, { ...dinner, what: 'Taxi' })
  await expect(expenses(grace)).toContainText(['Taxi', 'Dinner'])
})

test('two people correct the same expense offline', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, dinner)
  await expect(expenses(grace)).toHaveCount(1)
  for (const page of [ada, grace]) {
    await expect(connection(page)).toHaveText('Online')
    await page.context().setOffline(true)
    await expect(connection(page)).toHaveText('Offline')
  }

  await openExpense(ada, 'Dinner')
  await ada.getByLabel('Amount', { exact: true }).fill('20')
  await ada.getByLabel('Split').selectOption('By exact amounts')
  await ada.getByRole('textbox', { name: 'Grace' }).fill('20')
  await save(ada)
  await expect(balances(ada, 'EUR')).toHaveText(['Ada is owed €20.00', 'Grace owes €20.00'])
  await openExpense(grace, 'Dinner')
  await grace.getByLabel('Amount', { exact: true }).fill('12')
  await grace.getByLabel('What was it for?').fill('Dinner by the river')
  await save(grace)
  await expect(balances(grace, 'EUR')).toHaveText(['Ada is owed €6.00', 'Grace owes €6.00'])

  for (const page of [ada, grace]) await page.context().setOffline(false)

  // The later correction counts as a whole, with nothing of the other.
  for (const page of [ada, grace]) {
    await expect(connection(page)).toHaveText('Online')
    await expect(expenses(page)).toHaveText([
      /^Dinner by the river\s*Paid by Ada, split equally between Ada and Grace\s*€12.00$/,
    ])
    await expect(balances(page, 'EUR')).toHaveText(['Ada is owed €6.00', 'Grace owes €6.00'])
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
})

test('a form in use is not mixed with the correction of someone else', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, dinner)
  await openExpense(grace, 'Dinner')
  const amount = grace.getByLabel('Amount', { exact: true })
  const correct = async (value: string, currency: string) => {
    await openExpense(ada, 'Dinner')
    await ada.getByLabel('Amount', { exact: true }).fill(value)
    await ada.getByLabel('Currency').selectOption(currency)
    await save(ada)
    await expect(editor(ada)).toHaveCount(0)
  }

  await correct('15', 'EUR')
  await expect(amount).toHaveValue('15.00')
  await amount.fill('16')
  await correct('1500', 'JPY')
  await expect(
    grace.getByRole('alert').filter({ hasText: 'Saving replaces their correction' }),
  ).toBeVisible()
  await expect(grace.getByLabel('Currency')).toHaveValue('EUR')
  await save(grace)

  for (const page of [ada, grace]) await expect(expenses(page)).toContainText(['€16.00'])
})

test('a form in use keeps everyone in it', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace', 'Linus')
  await addExpense(ada, { ...dinner, amount: '30' })
  await openExpense(grace, 'Dinner')
  await grace.getByLabel('What was it for?').fill('Dinner by the river')

  await travellers(ada).getByRole('button', { name: 'Linus' }).click()
  await editor(ada).getByRole('button', { name: 'Remove traveller' }).click()
  await expect(travellers(ada)).toHaveText(['Ada', 'Grace'])
  await openExpense(ada, 'Dinner')
  await ada.getByRole('checkbox', { name: 'Linus (removed)' }).click()
  await save(ada)
  // Nothing on the trip mentions Linus any more.
  await expect(balances(ada, 'EUR')).toHaveText(['Ada is owed €15.00', 'Grace owes €15.00'])

  await expect(
    grace.getByRole('alert').filter({ hasText: 'Saving replaces their correction' }),
  ).toBeVisible()
  await expect(grace.getByRole('checkbox', { name: 'Linus' })).toBeChecked()
  await save(grace)
  for (const page of [ada, grace]) {
    await expect(balances(page, 'EUR')).toHaveText([
      'Ada is owed €20.00',
      'Grace owes €10.00',
      'Linus (removed) owes €10.00',
    ])
  }
})

test('an expense that someone deletes can be restored from its form', async ({
  browser,
  server,
}) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await addExpense(ada, dinner)
  await openExpense(grace, 'Dinner')
  await grace.getByLabel('Amount', { exact: true }).fill('12')
  await openExpense(ada, 'Dinner')
  await editor(ada).getByRole('button', { name: 'Delete expense' }).click()

  const notice = grace.getByRole('alert').filter({ hasText: 'Someone deleted this expense.' })
  await expect(notice).toBeVisible()
  await expect(editor(grace).getByRole('button', { name: 'Save' })).toBeDisabled()
  await notice.getByRole('button', { name: 'Restore' }).click()
  await expect(notice).toHaveCount(0)
  await save(grace)

  for (const page of [ada, grace]) await expect(expenses(page)).toContainText(['€12.00'])
})

test('expenses are added offline and survive a reload', async ({ browser, server }) => {
  const [ada, grace] = await openSharedExpenses(browser, server, 'Ada', 'Grace')
  await expect(connection(ada)).toHaveText('Online')
  await ada.context().setOffline(true)
  await expect(connection(ada)).toHaveText('Offline')
  await linkTraveller(ada, 'Ada', 'You')
  await addExpense(ada, { ...dinner, by: 'Ada (you)' })
  await ada.context().setOffline(false)

  await expect(connection(ada)).toHaveText('Online')
  await ada.reload()
  await openExpenses(ada)
  await expect(balances(ada, 'EUR')).toHaveText(['Ada (you) is owed €5.00', 'Grace owes €5.00'])
  await expect(balances(grace, 'EUR')).toHaveText(['Ada is owed €5.00', 'Grace owes €5.00'])
})
