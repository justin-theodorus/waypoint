from collections.abc import Callable

import pytest
from waypoint_core import (
    MAX_AMOUNT,
    Balance,
    EqualSplit,
    ExactSplit,
    Expense,
    InvalidOperationError,
    OperationId,
    Replica,
    Revision,
    Share,
    Traveller,
)

ALICE = "a11ce0"
BOB = "b0b000"
UNKNOWN = OperationId("c", 1)


class Trip:
    """Alice's phone and Bob's phone, with three travellers that both have."""

    def __init__(self) -> None:
        self.alice, self.bob = Replica("a", ALICE), Replica("b", BOB)
        self.ada, self.ben, self.cleo = (
            self.alice.add_traveller(name, now_ms=1).id for name in ("Ada", "Ben", "Cleo")
        )
        self.exchange()

    def exchange(self) -> None:
        self.bob.receive(self.alice.missing_from(self.bob.version_vector()))
        self.alice.receive(self.bob.missing_from(self.alice.version_vector()))

    def dinner(self, amount: int = 9000, currency: str = "EUR") -> Revision:
        """Paid by Ada for all three."""
        return Revision(amount, currency, self.ada, EqualSplit((self.ada, self.ben, self.cleo)))

    def balances(self, currency: str = "EUR") -> list[int]:
        """Those of Ada, Ben and Cleo, in both copies."""
        trip = self.alice.trip()
        assert self.bob.trip() == trip
        found = {each.traveller: each.amount for each in trip.balances if each.currency == currency}
        assert sum(found.values()) == 0
        return [found[traveller] for traveller in (self.ada, self.ben, self.cleo)]


def test_an_expense_shows_what_was_said_and_gives_balances() -> None:
    trip = Trip()

    added = trip.alice.add_expense(trip.dinner(), now_ms=1)

    assert trip.alice.trip().expenses == (Expense(added.id, trip.dinner()),)
    assert trip.alice.trip().balances == (
        Balance("EUR", trip.ada, 6000),
        Balance("EUR", trip.ben, -3000),
        Balance("EUR", trip.cleo, -3000),
    )


def test_an_expense_can_be_split_by_exact_amounts() -> None:
    trip = Trip()
    split = ExactSplit((Share(trip.cleo, 700), Share(trip.ben, 300)))

    trip.alice.add_expense(Revision(1000, "EUR", trip.ada, split), now_ms=1)
    trip.exchange()

    assert trip.balances() == [1000, -300, -700]


@pytest.mark.parametrize(
    ("amount", "shares"), [(1000, [334, 333, 333]), (1001, [334, 334, 333]), (2, [1, 1, 0])]
)
def test_leftover_units_go_to_the_lowest_ids_in_whatever_order_travellers_are_listed(
    amount: int, shares: list[int]
) -> None:
    trip = Trip()
    split = EqualSplit((trip.cleo, trip.ada, trip.ben))

    trip.alice.add_expense(Revision(amount, "EUR", trip.cleo, split), now_ms=1)
    trip.exchange()

    assert trip.balances() == [-shares[0], -shares[1], amount - shares[2]]


def test_balances_are_separate_for_each_currency() -> None:
    trip = Trip()

    trip.alice.add_expense(trip.dinner(300, "JPY"), now_ms=1)
    trip.bob.add_expense(trip.dinner(600, "EUR"), now_ms=2)
    trip.exchange()

    assert [each.currency for each in trip.alice.trip().balances] == ["EUR"] * 3 + ["JPY"] * 3
    assert trip.balances("EUR") == [400, -200, -200]
    assert trip.balances("JPY") == [200, -100, -100]


def test_correcting_an_expense_replaces_all_of_it() -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    corrected = Revision(500, "JPY", trip.ben, EqualSplit((trip.cleo,)))

    trip.alice.correct_expense(expense, corrected, now_ms=1)

    assert trip.alice.trip().expenses == (Expense(expense, corrected),)
    assert trip.alice.trip().balances == (
        Balance("JPY", trip.ben, 500),
        Balance("JPY", trip.cleo, -500),
    )


@pytest.mark.parametrize(("bob_ms", "is_bobs"), [(1000, False), (9000, True)])
def test_of_two_concurrent_corrections_exactly_the_later_one_counts(
    bob_ms: int, is_bobs: bool
) -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    trip.exchange()
    of_alice = Revision(1200, "EUR", trip.ada, EqualSplit((trip.ada, trip.ben)))
    shares = (Share(trip.ada, 900), Share(trip.cleo, 100))
    of_bob = Revision(1000, "EUR", trip.ben, ExactSplit(shares))

    trip.alice.correct_expense(expense, of_alice, now_ms=5000)
    trip.bob.correct_expense(expense, of_bob, now_ms=bob_ms)
    trip.exchange()

    winner = of_bob if is_bobs else of_alice
    assert trip.alice.trip().expenses == trip.bob.trip().expenses == (Expense(expense, winner),)


def test_deleting_an_expense_wins_over_a_concurrent_correction_until_restored() -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    trip.exchange()

    trip.alice.delete_expense(expense, now_ms=5000)
    trip.bob.correct_expense(expense, trip.dinner(300), now_ms=9000)
    trip.exchange()
    for replica in (trip.alice, trip.bob):
        assert replica.trip().expenses == ()
        assert replica.trip().balances == ()

    trip.alice.restore_expense(expense, now_ms=1)
    trip.exchange()
    assert trip.alice.trip().expenses == (Expense(expense, trip.dinner(300)),)
    assert trip.balances() == [200, -100, -100]


def test_a_removed_traveller_still_counts_while_part_of_an_expense() -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    trip.alice.delete_traveller(trip.ben, now_ms=1)
    trip.exchange()

    assert [each.id for each in trip.alice.trip().travellers] == [trip.ada, trip.cleo]
    assert trip.alice.trip().removed_travellers == (Traveller(trip.ben, "Ben", None),)
    assert trip.balances() == [6000, -3000, -3000]

    without_ben = Revision(9000, "EUR", trip.ada, EqualSplit((trip.ada, trip.cleo)))
    trip.alice.correct_expense(expense, without_ben, now_ms=1)
    assert trip.alice.trip().removed_travellers == ()


def test_a_removed_payer_still_counts() -> None:
    trip = Trip()
    trip.alice.add_expense(Revision(100, "EUR", trip.ada, EqualSplit((trip.ben,))), now_ms=1)

    trip.alice.delete_traveller(trip.ada, now_ms=1)

    assert trip.alice.trip().removed_travellers == (Traveller(trip.ada, "Ada", None),)
    assert trip.alice.trip().balances[0] == Balance("EUR", trip.ada, 100)


def test_a_repayment_settles_a_balance_also_of_a_removed_traveller() -> None:
    trip = Trip()
    trip.alice.add_expense(trip.dinner(), now_ms=1)
    trip.alice.delete_traveller(trip.ben, now_ms=1)

    trip.alice.add_expense(Revision(3000, "EUR", trip.ben, EqualSplit((trip.ada,))), now_ms=1)
    trip.exchange()

    assert trip.balances() == [3000, 0, -3000]


def test_a_repayment_is_paid_by_one_traveller_entirely_for_another() -> None:
    trip = Trip()
    ada, ben, cleo = trip.ada, trip.ben, trip.cleo

    assert Revision(5, "EUR", ada, EqualSplit((ben,))).is_repayment
    assert Revision(5, "EUR", ada, ExactSplit((Share(ben, 5),))).is_repayment
    assert not Revision(5, "EUR", ada, EqualSplit((ada,))).is_repayment
    assert not Revision(5, "EUR", ada, EqualSplit((ada, ben))).is_repayment
    assert not Revision(5, "EUR", ada, EqualSplit((ben, cleo))).is_repayment


def test_expenses_show_in_the_order_they_were_added() -> None:
    trip = Trip()

    # The later one has the lower ID, and a correction does not move an expense.
    first = trip.bob.add_expense(trip.dinner(), now_ms=5).id
    second = trip.alice.add_expense(trip.dinner(), now_ms=9).id
    trip.exchange()
    trip.alice.correct_expense(first, trip.dinner(300), now_ms=10)
    trip.exchange()

    assert [each.id for each in trip.alice.trip().expenses] == [first, second]
    assert trip.bob.trip() == trip.alice.trip()


@pytest.mark.parametrize(
    "make",
    [
        lambda ada, ben: Revision(0, "EUR", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision(MAX_AMOUNT + 1, "EUR", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision(10, "eur", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision(10, "EUR", ada, EqualSplit(())),
        lambda ada, ben: Revision(10, "EUR", ada, EqualSplit((ben, ben))),
        lambda ada, ben: Revision(10, "EUR", ada, ExactSplit(())),
        lambda ada, ben: Revision(10, "EUR", ada, ExactSplit((Share(ben, 5), Share(ben, 5)))),
        lambda ada, ben: Revision(10, "EUR", ada, ExactSplit((Share(ben, 10), Share(ada, 0)))),
        lambda ada, ben: Revision(10, "EUR", ada, ExactSplit((Share(ben, 5), Share(ada, 4)))),
    ],
    ids=[
        "no amount",
        "too large",
        "lowercase currency",
        "for nobody",
        "for someone twice",
        "no shares",
        "two shares for one",
        "an empty share",
        "shares that do not add up",
    ],
)
def test_refuses_a_revision_that_makes_no_sense(
    make: Callable[[OperationId, OperationId], Revision],
) -> None:
    trip = Trip()

    with pytest.raises(InvalidOperationError):
        make(trip.ada, trip.ben)


def test_the_largest_amount_is_accepted() -> None:
    trip = Trip()

    trip.alice.add_expense(trip.dinner(MAX_AMOUNT), now_ms=1)
    trip.exchange()

    # The leftover unit is Ada's.
    third = (MAX_AMOUNT - 1) // 3
    assert trip.balances() == [2 * third, -third, -third]


def test_refuses_an_expense_with_someone_who_was_never_a_traveller() -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    before = trip.alice.version_vector()

    for revision in (
        Revision(10, "EUR", UNKNOWN, EqualSplit((trip.ada,))),
        Revision(10, "EUR", trip.ada, EqualSplit((expense,))),
    ):
        with pytest.raises(ValueError, match="not a traveller"):
            trip.alice.add_expense(revision, now_ms=1)
        with pytest.raises(ValueError, match="not a traveller"):
            trip.alice.correct_expense(expense, revision, now_ms=1)

    assert trip.alice.version_vector() == before


def test_refuses_to_change_an_expense_that_is_not_on_the_trip() -> None:
    trip = Trip()
    expense = trip.alice.add_expense(trip.dinner(), now_ms=1).id
    with pytest.raises(ValueError, match="not deleted"):
        trip.alice.restore_expense(expense, now_ms=1)
    trip.alice.delete_expense(expense, now_ms=1)

    for missing in (expense, trip.ada, UNKNOWN):
        with pytest.raises(ValueError, match="expense is not on the trip"):
            trip.alice.correct_expense(missing, trip.dinner(), now_ms=1)
        with pytest.raises(ValueError, match="expense is not on the trip"):
            trip.alice.delete_expense(missing, now_ms=1)
