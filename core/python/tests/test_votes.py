from itertools import permutations

import pytest
from waypoint_core import Operation, OperationId, Replica, SetVote, Stop, Timestamp

ALICE = "a11ce0"
BOB = "b0b000"


def make_stop() -> tuple[Replica, Replica, OperationId]:
    """Alice's phone and Bob's phone, and a stop in Ideas that both have."""
    alice, bob = Replica("a", ALICE), Replica("b", BOB)
    stop = alice.add_stop(day=None, after=None, now_ms=1)
    bob.receive([stop])
    return alice, bob, stop.id


def exchange(*replicas: Replica) -> None:
    for receiver in replicas:
        for sender in replicas:
            receiver.receive(sender.missing_from(receiver.version_vector()))


def only_stop(replica: Replica) -> Stop:
    trip = replica.trip()
    [stop] = [stop for stops in (*(day.stops for day in trip.days), trip.ideas) for stop in stops]
    return stop


def votes(replica: Replica) -> tuple[tuple[str, ...], tuple[str, ...]]:
    stop = only_stop(replica)
    return stop.yes_votes, stop.no_votes


def test_votes_of_different_users_all_count() -> None:
    alice, bob, stop = make_stop()
    carol = Replica("c", "ca201")
    carol.receive(alice.missing_from({}))
    # Bob first, because the order must not depend on arrival.
    bob.set_vote(stop, True, now_ms=1)
    alice.set_vote(stop, True, now_ms=2)
    carol.set_vote(stop, False, now_ms=3)

    exchange(alice, bob, carol)

    assert votes(alice) == votes(bob) == votes(carol) == ((ALICE, BOB), ("ca201",))


def test_a_user_can_change_a_vote_and_take_it_back() -> None:
    alice, _, stop = make_stop()

    alice.set_vote(stop, True, now_ms=1)
    assert votes(alice) == ((ALICE,), ())

    alice.set_vote(stop, False, now_ms=1)
    assert votes(alice) == ((), (ALICE,))

    alice.set_vote(stop, None, now_ms=1)
    assert votes(alice) == ((), ())


@pytest.mark.parametrize(("laptop_ms", "is_yes"), [(1000, True), (9000, False)])
def test_a_user_voting_from_two_replicas_has_one_vote_and_the_later_one_wins(
    laptop_ms: int, is_yes: bool
) -> None:
    phone, bob, stop = make_stop()
    laptop = Replica("c", ALICE)
    laptop.receive(phone.missing_from({}))
    phone.set_vote(stop, True, now_ms=5000)
    laptop.set_vote(stop, False, now_ms=laptop_ms)

    exchange(phone, laptop, bob)

    assert votes(phone) == votes(laptop) == votes(bob)
    assert votes(bob) == (((ALICE,), ()) if is_yes else ((), (ALICE,)))


def test_votes_on_two_stops_are_separate() -> None:
    alice, _, first = make_stop()
    second = alice.add_stop(day=None, after=first, now_ms=1).id

    alice.set_vote(first, True, now_ms=1)
    alice.set_vote(second, False, now_ms=1)

    assert [(stop.yes_votes, stop.no_votes) for stop in alice.trip().ideas] == [
        ((ALICE,), ()),
        ((), (ALICE,)),
    ]


def test_a_stop_keeps_its_votes_when_it_moves_between_ideas_and_days() -> None:
    alice, bob, stop = make_stop()
    day = alice.add_day(after=None, now_ms=1).id
    alice.set_vote(stop, True, now_ms=1)

    alice.move_stop(stop, day=day, after=None, now_ms=1)
    # Made before Bob knows that the stop has moved.
    bob.set_vote(stop, False, now_ms=1)
    exchange(alice, bob)
    assert alice.trip().ideas == bob.trip().ideas == ()
    assert votes(alice) == votes(bob) == ((ALICE,), (BOB,))

    bob.move_stop(stop, day=None, after=None, now_ms=1)
    exchange(alice, bob)
    assert [idea.id for idea in alice.trip().ideas] == [stop]
    assert votes(alice) == votes(bob) == ((ALICE,), (BOB,))


def test_votes_on_a_deleted_stop_come_back_with_it() -> None:
    alice, bob, stop = make_stop()
    alice.set_vote(stop, True, now_ms=1)
    alice.delete_stop(stop, now_ms=1)
    bob.set_vote(stop, False, now_ms=9000)

    exchange(alice, bob)
    assert alice.trip().ideas == bob.trip().ideas == ()

    alice.restore_stop(stop, now_ms=1)
    exchange(alice, bob)
    assert votes(alice) == votes(bob) == ((ALICE,), (BOB,))


def test_a_vote_is_held_until_its_stop_arrives() -> None:
    alice, bob, stop = make_stop()
    vote = bob.set_vote(stop, True, now_ms=1)

    for arrivals in permutations([vote, *alice.missing_from({})]):
        reader = Replica("c", ALICE)
        reader.receive([vote])
        assert reader.version_vector() == {}

        reader.receive(arrivals)
        assert votes(reader) == ((BOB,), ())


def test_a_vote_on_something_else_has_no_effect() -> None:
    alice, _, stop = make_stop()
    day = alice.add_day(after=None, now_ms=1).id
    before = alice.trip()

    alice.receive([Operation(OperationId("e", 1), Timestamp(1, 0), BOB, SetVote(day, True))])

    assert alice.trip() == before
    assert alice.version_vector()["e"] == 1
    assert only_stop(alice).id == stop


def test_refuses_a_vote_on_a_stop_that_is_not_on_the_trip() -> None:
    alice, _, stop = make_stop()
    alice.delete_stop(stop, now_ms=1)

    for missing in (stop, OperationId("c", 1)):
        with pytest.raises(ValueError, match="stop is not on the trip"):
            alice.set_vote(missing, True, now_ms=1)
