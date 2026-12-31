from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from waypoint_core.operations import EqualSplit, ExactSplit, OperationId, Revision


@dataclass(frozen=True, slots=True)
class Balance:
    """What a traveller is owed in one currency, in minor units, or owes if it is negative."""

    currency: str
    traveller: OperationId
    amount: int


def balances(revisions: Iterable[Revision]) -> tuple[Balance, ...]:
    """The balances that the counting revisions of all expenses give, by currency and traveller.

    Everyone who is part of an expense in a currency has one there, even if it is zero. Those of one
    currency always add up to zero.
    """
    amounts = defaultdict[tuple[str, OperationId], int](int)
    for revision in revisions:
        amounts[revision.currency, revision.payer] += revision.amount
        for traveller, share in _shares(revision).items():
            amounts[revision.currency, traveller] -= share
    return tuple(
        Balance(currency, traveller, amount)
        for (currency, traveller), amount in sorted(amounts.items())
    )


def _shares(revision: Revision) -> dict[OperationId, int]:
    """What each traveller in the split carries. Together this is always the whole amount."""
    match revision.split:
        case ExactSplit(shares):
            return {share.traveller: share.amount for share in shares}
        case EqualSplit(travellers):
            share, leftover = divmod(revision.amount, len(travellers))
            return {
                traveller: share + (1 if index < leftover else 0)
                for index, traveller in enumerate(sorted(travellers))
            }
