# Expenses are whole revisions, and balances are derived

A correction of an expense carries all of it: description, amount, currency, payer and split. The latest revision counts, as one last-writer-wins value. Fields that merge separately, as those of a stop do, would let the amount of one correction meet the split of another, and shares that add up in both corrections would no longer add up in the result.

Balances are worked out from the counting revisions whenever the trip is read, and never sent. An equal split says only between whom, so each replica divides the amount itself. When that leaves minor units over, they go one each to the travellers in the split with the lowest IDs, compared by replica ID and then by sequence number. The order in which the split lists them does not matter.

The description says what the expense was for, and may be empty. Nothing is derived from it, so it changes no balance, and a repayment is recognised by its payer and split alone.

## Consequences

Everyone sees the same balances, and those of one currency always add up to zero. The same travellers carry the leftover unit each time. Spreading it over expenses would be fairer by a few cents, but harder to check by hand.

Of two concurrent corrections only one survives, even if they changed different things. The other remains in history.

A traveller who is deleted keeps their part in every expense, because taking it away would change what the others owe. They show as removed for as long as an expense that counts includes them. An expense can also still be added for them, so that they can settle what they owe.

An amount is at most 10^12 minor units, so that JavaScript can add up 9,000 of the largest expenses exactly.
