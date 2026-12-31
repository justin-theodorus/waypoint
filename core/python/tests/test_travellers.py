from collections.abc import Callable

import pytest
from waypoint_core import InvalidOperationError, Operation, OperationId, Replica, Traveller

ALICE = "a11ce0"
BOB = "b0b000"
UNKNOWN = OperationId("c", 1)


def make_replicas() -> tuple[Replica, Replica, OperationId]:
    """Alice's phone and Bob's phone, and a traveller that both have."""
    alice, bob = Replica("a", ALICE), Replica("b", BOB)
    ada = alice.add_traveller("Ada", now_ms=1)
    bob.receive([ada])
    return alice, bob, ada.id


def exchange(first: Replica, second: Replica) -> None:
    second.receive(first.missing_from(second.version_vector()))
    first.receive(second.missing_from(first.version_vector()))


def test_travellers_show_in_the_order_they_were_added() -> None:
    alice, bob, ada = make_replicas()

    # The later one has the lower ID.
    child = bob.add_traveller("Child", now_ms=5)
    friend = alice.add_traveller("Friend", now_ms=9)
    exchange(alice, bob)

    assert alice.trip().travellers == (
        Traveller(ada, "Ada", None),
        Traveller(child.id, "Child", None),
        Traveller(friend.id, "Friend", None),
    )
    assert bob.trip() == alice.trip()


def test_a_traveller_can_be_renamed_and_linked_to_a_member() -> None:
    alice, _, ada = make_replicas()

    alice.set_traveller_name(ada, "Ada L.", now_ms=1)
    alice.set_traveller_member(ada, ALICE, now_ms=1)
    assert alice.trip().travellers == (Traveller(ada, "Ada L.", ALICE),)

    alice.set_traveller_member(ada, None, now_ms=1)
    assert alice.trip().travellers == (Traveller(ada, "Ada L.", None),)


def test_concurrent_changes_of_the_name_and_the_link_both_survive() -> None:
    alice, bob, ada = make_replicas()

    alice.set_traveller_name(ada, "Ada L.", now_ms=2)
    bob.set_traveller_member(ada, BOB, now_ms=3)
    exchange(alice, bob)

    assert alice.trip().travellers == bob.trip().travellers == (Traveller(ada, "Ada L.", BOB),)


def test_the_later_of_two_concurrent_names_wins() -> None:
    alice, bob, ada = make_replicas()

    alice.set_traveller_name(ada, "later", now_ms=9)
    bob.set_traveller_name(ada, "earlier", now_ms=5)
    exchange(alice, bob)

    assert alice.trip().travellers == bob.trip().travellers == (Traveller(ada, "later", None),)


def test_deleting_a_traveller_wins_over_a_concurrent_change_until_restored() -> None:
    alice, bob, ada = make_replicas()

    alice.delete_traveller(ada, now_ms=5)
    bob.set_traveller_name(ada, "Ada L.", now_ms=9)
    exchange(alice, bob)
    assert alice.trip().travellers == bob.trip().travellers == ()

    bob.restore_traveller(ada, now_ms=9)
    exchange(alice, bob)
    assert alice.trip().travellers == bob.trip().travellers == (Traveller(ada, "Ada L.", None),)


def test_a_deleted_traveller_who_is_part_of_no_expense_does_not_show() -> None:
    alice, _, ada = make_replicas()

    alice.delete_traveller(ada, now_ms=1)

    assert alice.trip().removed_travellers == ()


@pytest.mark.parametrize(
    "change",
    [
        lambda replica, traveller: replica.set_traveller_name(traveller, "Ada", now_ms=1),
        lambda replica, traveller: replica.set_traveller_member(traveller, ALICE, now_ms=1),
        lambda replica, traveller: replica.delete_traveller(traveller, now_ms=1),
    ],
    ids=["rename", "link", "delete"],
)
def test_refuses_to_change_a_traveller_that_is_not_on_the_trip(
    change: Callable[[Replica, OperationId], Operation],
) -> None:
    alice, _, ada = make_replicas()
    alice.delete_traveller(ada, now_ms=1)
    before = alice.version_vector()

    for traveller in (ada, UNKNOWN):
        with pytest.raises(ValueError, match="traveller is not on the trip"):
            change(alice, traveller)

    assert alice.version_vector() == before


def test_refuses_to_restore_a_traveller_that_is_not_deleted() -> None:
    alice, _, ada = make_replicas()

    for traveller in (ada, UNKNOWN):
        with pytest.raises(ValueError, match="not deleted"):
            alice.restore_traveller(traveller, now_ms=1)


def test_refuses_a_member_that_is_not_an_id() -> None:
    alice, _, ada = make_replicas()

    with pytest.raises(InvalidOperationError):
        alice.set_traveller_member(ada, "ada@example.com", now_ms=1)
