from collections.abc import Callable
from dataclasses import replace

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


class Group:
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
        return Revision(
            "Dinner", amount, currency, self.ada, EqualSplit((self.ada, self.ben, self.cleo))
        )

    def balances(self, currency: str = "EUR") -> list[int]:
        """Those of Ada, Ben and Cleo, in both copies."""
        trip = self.alice.trip()
        assert self.bob.trip() == trip
        found = {each.traveller: each.amount for each in trip.balances if each.currency == currency}
        assert sum(found.values()) == 0
        return [found[traveller] for traveller in (self.ada, self.ben, self.cleo)]


def test_an_expense_shows_what_was_said_and_gives_balances() -> None:
    group = Group()

    added = group.alice.add_expense(group.dinner(), now_ms=1)

    assert group.alice.trip().expenses == (Expense(added.id, group.dinner()),)
    assert group.alice.trip().balances == (
        Balance("EUR", group.ada, 6000),
        Balance("EUR", group.ben, -3000),
        Balance("EUR", group.cleo, -3000),
    )


def test_an_expense_can_be_split_by_exact_amounts() -> None:
    group = Group()
    split = ExactSplit((Share(group.cleo, 700), Share(group.ben, 300)))

    group.alice.add_expense(Revision("Dinner", 1000, "EUR", group.ada, split), now_ms=1)
    group.exchange()

    assert group.balances() == [1000, -300, -700]


@pytest.mark.parametrize(
    ("amount", "shares"), [(1000, [334, 333, 333]), (1001, [334, 334, 333]), (2, [1, 1, 0])]
)
def test_leftover_units_go_to_the_lowest_ids_in_whatever_order_travellers_are_listed(
    amount: int, shares: list[int]
) -> None:
    group = Group()
    split = EqualSplit((group.cleo, group.ada, group.ben))

    group.alice.add_expense(Revision("Dinner", amount, "EUR", group.cleo, split), now_ms=1)
    group.exchange()

    assert group.balances() == [-shares[0], -shares[1], amount - shares[2]]


def test_balances_are_separate_for_each_currency() -> None:
    group = Group()

    group.alice.add_expense(group.dinner(300, "JPY"), now_ms=1)
    group.bob.add_expense(group.dinner(600, "EUR"), now_ms=2)
    group.exchange()

    assert [each.currency for each in group.alice.trip().balances] == ["EUR"] * 3 + ["JPY"] * 3
    assert group.balances("EUR") == [400, -200, -200]
    assert group.balances("JPY") == [200, -100, -100]


def test_correcting_an_expense_replaces_all_of_it() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    corrected = Revision("Lunch", 500, "JPY", group.ben, EqualSplit((group.cleo,)))

    group.alice.correct_expense(expense, corrected, now_ms=1)

    assert group.alice.trip().expenses == (Expense(expense, corrected),)
    assert group.alice.trip().balances == (
        Balance("JPY", group.ben, 500),
        Balance("JPY", group.cleo, -500),
    )


def test_correcting_only_the_description_leaves_the_balances() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    before = group.alice.trip().balances

    for description in ("Dinner in Kyoto", ""):
        corrected = replace(group.dinner(), description=description)
        group.alice.correct_expense(expense, corrected, now_ms=1)

        assert group.alice.trip().expenses == (Expense(expense, corrected),)
        assert group.alice.trip().balances == before


@pytest.mark.parametrize(("bob_ms", "is_bobs"), [(1000, False), (9000, True)])
def test_of_two_concurrent_corrections_exactly_the_later_one_counts(
    bob_ms: int, is_bobs: bool
) -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    group.exchange()
    of_alice = Revision("Sushi", 1200, "EUR", group.ada, EqualSplit((group.ada, group.ben)))
    shares = (Share(group.ada, 900), Share(group.cleo, 100))
    of_bob = Revision("Ramen", 1000, "EUR", group.ben, ExactSplit(shares))

    group.alice.correct_expense(expense, of_alice, now_ms=5000)
    group.bob.correct_expense(expense, of_bob, now_ms=bob_ms)
    group.exchange()

    winner = of_bob if is_bobs else of_alice
    assert group.alice.trip().expenses == group.bob.trip().expenses == (Expense(expense, winner),)


def test_deleting_an_expense_wins_over_a_concurrent_correction_until_restored() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    group.exchange()

    group.alice.delete_expense(expense, now_ms=5000)
    group.bob.correct_expense(expense, group.dinner(300), now_ms=9000)
    group.exchange()
    for replica in (group.alice, group.bob):
        assert replica.trip().expenses == ()
        assert replica.trip().balances == ()

    group.alice.restore_expense(expense, now_ms=1)
    group.exchange()
    assert group.alice.trip().expenses == (Expense(expense, group.dinner(300)),)
    assert group.balances() == [200, -100, -100]


def test_a_removed_traveller_still_counts_while_part_of_an_expense() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    group.alice.delete_traveller(group.ben, now_ms=1)
    group.exchange()

    assert [each.id for each in group.alice.trip().travellers] == [group.ada, group.cleo]
    assert group.alice.trip().removed_travellers == (Traveller(group.ben, "Ben", None),)
    assert group.balances() == [6000, -3000, -3000]

    without_ben = Revision("Dinner", 9000, "EUR", group.ada, EqualSplit((group.ada, group.cleo)))
    group.alice.correct_expense(expense, without_ben, now_ms=1)
    assert group.alice.trip().removed_travellers == ()


def test_a_removed_payer_still_counts() -> None:
    group = Group()
    group.alice.add_expense(
        Revision("Dinner", 100, "EUR", group.ada, EqualSplit((group.ben,))), now_ms=1
    )

    group.alice.delete_traveller(group.ada, now_ms=1)

    assert group.alice.trip().removed_travellers == (Traveller(group.ada, "Ada", None),)
    assert group.alice.trip().balances[0] == Balance("EUR", group.ada, 100)


def test_a_repayment_settles_a_balance_also_of_a_removed_traveller() -> None:
    group = Group()
    group.alice.add_expense(group.dinner(), now_ms=1)
    group.alice.delete_traveller(group.ben, now_ms=1)

    group.alice.add_expense(
        Revision("", 3000, "EUR", group.ben, EqualSplit((group.ada,))), now_ms=1
    )
    group.exchange()

    assert group.balances() == [3000, 0, -3000]


def test_a_repayment_is_paid_by_one_traveller_entirely_for_another() -> None:
    group = Group()
    ada, ben, cleo = group.ada, group.ben, group.cleo

    for description in ("", "Dinner", "Repayment"):
        assert Revision(description, 5, "EUR", ada, EqualSplit((ben,))).is_repayment
        assert not Revision(description, 5, "EUR", ada, EqualSplit((ada, ben))).is_repayment
    assert Revision("Dinner", 5, "EUR", ada, ExactSplit((Share(ben, 5),))).is_repayment
    assert not Revision("Dinner", 5, "EUR", ada, EqualSplit((ada,))).is_repayment
    assert not Revision("Dinner", 5, "EUR", ada, EqualSplit((ben, cleo))).is_repayment


def test_expenses_show_in_the_order_they_were_added() -> None:
    group = Group()

    # The later one has the lower ID, and a correction does not move an expense.
    first = group.bob.add_expense(group.dinner(), now_ms=5).id
    second = group.alice.add_expense(group.dinner(), now_ms=9).id
    group.exchange()
    group.alice.correct_expense(first, group.dinner(300), now_ms=10)
    group.exchange()

    assert [each.id for each in group.alice.trip().expenses] == [first, second]
    assert group.bob.trip() == group.alice.trip()


@pytest.mark.parametrize(
    "make",
    [
        lambda ada, ben: Revision("a\0b", 10, "EUR", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision("Dinner", 0, "EUR", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision("Dinner", MAX_AMOUNT + 1, "EUR", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision("Dinner", 10, "eur", ada, EqualSplit((ben,))),
        lambda ada, ben: Revision("Dinner", 10, "EUR", ada, EqualSplit(())),
        lambda ada, ben: Revision("Dinner", 10, "EUR", ada, EqualSplit((ben, ben))),
        lambda ada, ben: Revision("Dinner", 10, "EUR", ada, ExactSplit(())),
        lambda ada, ben: Revision(
            "Dinner", 10, "EUR", ada, ExactSplit((Share(ben, 5), Share(ben, 5)))
        ),
        lambda ada, ben: Revision(
            "Dinner", 10, "EUR", ada, ExactSplit((Share(ben, 10), Share(ada, 0)))
        ),
        lambda ada, ben: Revision(
            "Dinner", 10, "EUR", ada, ExactSplit((Share(ben, 5), Share(ada, 4)))
        ),
    ],
    ids=[
        "a description with NUL",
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
    group = Group()

    with pytest.raises(InvalidOperationError):
        make(group.ada, group.ben)


def test_the_largest_amount_is_accepted() -> None:
    group = Group()

    group.alice.add_expense(group.dinner(MAX_AMOUNT), now_ms=1)
    group.exchange()

    # The leftover unit is Ada's.
    third = (MAX_AMOUNT - 1) // 3
    assert group.balances() == [2 * third, -third, -third]


def test_refuses_an_expense_with_someone_who_was_never_a_traveller() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    before = group.alice.version_vector()

    for revision in (
        Revision("Dinner", 10, "EUR", UNKNOWN, EqualSplit((group.ada,))),
        Revision("Dinner", 10, "EUR", group.ada, EqualSplit((expense,))),
    ):
        with pytest.raises(ValueError, match="not a traveller"):
            group.alice.add_expense(revision, now_ms=1)
        with pytest.raises(ValueError, match="not a traveller"):
            group.alice.correct_expense(expense, revision, now_ms=1)

    assert group.alice.version_vector() == before


def test_refuses_to_change_an_expense_that_is_not_on_the_trip() -> None:
    group = Group()
    expense = group.alice.add_expense(group.dinner(), now_ms=1).id
    with pytest.raises(ValueError, match="not deleted"):
        group.alice.restore_expense(expense, now_ms=1)
    group.alice.delete_expense(expense, now_ms=1)

    for missing in (expense, group.ada, UNKNOWN):
        with pytest.raises(ValueError, match="expense is not on the trip"):
            group.alice.correct_expense(missing, group.dinner(), now_ms=1)
        with pytest.raises(ValueError, match="expense is not on the trip"):
            group.alice.delete_expense(missing, now_ms=1)
