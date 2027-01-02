# Waypoint

Waypoint is a shared trip board that a group edits together, online or offline. This glossary fixes the words used for the plan, the people, the money and the way copies of a trip are kept in agreement.

## Language

### The plan

**Trip**:
One shared plan with a start date, an ordered set of days and its own members. It is the unit of sharing and of access.
_Avoid_: Board, room, document

**Day**:
An ordered slot in a trip with its own identity. Its calendar date follows from the trip's start date and the day's place in the order. While a day is deleted, its stops appear in Ideas.
_Avoid_: Date, column

**Stop**:
A single thing the group might do or has planned, such as a place to visit or a meal. It is always in exactly one place: a day or Ideas.
_Avoid_: Item, itinerary item, place, option, activity

**Ideas**:
The part of a trip that holds stops not yet assigned to a day.
_Avoid_: Backlog, wishlist, options list

**Schedule**:
To move a stop from Ideas to a day. The stop keeps its identity and its votes.
_Avoid_: Promote, copy, convert

**Pin**:
How a stop with a location appears on the map. It is not a separate thing from the stop.
_Avoid_: Marker, map item

**Vote**:
One member's current yes or no on one stop. A member holds at most one vote per stop and may change it.
_Avoid_: Like, score, count

**Full**:
Said of a trip that has as many operations as it can take. The board stops changing it a little earlier than the server, so that what was made offline still arrives. It can still be read, shared and deleted, but not made smaller.
_Avoid_: Closed, archived, locked

### People

**User**:
A person with a Waypoint account, independent of any trip.
_Avoid_: Account

**Display name**:
The name that a user chose for others to see, the same on all their trips. Until they choose one, others see the part of their email before the @. Two users may have the same one. It is not the name of a traveller, which belongs to one trip and which any editor can change.
_Avoid_: Username, nickname, profile name

**Member**:
A user with a role on a particular trip.
_Avoid_: Participant, collaborator

**Role**:
What a member may do on a trip: owner, editor or viewer. A trip has exactly one owner, until they delete it.
_Avoid_: Permission level, organizer

**Invite**:
A link that makes whoever opens it a member with a certain role, until it expires or the owner revokes it.
_Avoid_: Invitation, share link

**Traveller**:
A named person on the trip whom expenses can be split between. A traveller may be linked to a member, but need not be, and a member need not be a traveller.
_Avoid_: Participant, guest, payer

**Presence**:
Who is on a trip right now, which day or stop they are on, and where they point. It is momentary and never part of the trip or its history.
_Avoid_: Status, activity

### Money

**Expense**:
A cost in one currency that one traveller paid on behalf of one or more travellers, with a description of what it was for.
_Avoid_: Bill, transaction, entry

**Revision**:
A complete statement of an expense at one point in its history. Correcting an expense adds a revision, and only the latest one counts.
_Avoid_: Edit, version, replacement entry

**Split**:
How the amount of an expense is divided between the travellers it was paid for, equally or by exact amounts.
_Avoid_: Allocation, division

**Repayment**:
An expense paid by one traveller entirely on behalf of another, to settle what they owe.
_Avoid_: Settlement, transfer

**Balance**:
What a traveller is owed or owes in one currency, derived from the current revisions of all expenses. A traveller has one balance per currency, never a converted total.
_Avoid_: Debt, total

### Keeping copies in agreement

**Replica**:
One user's copy of their trips in one browser profile, shared by all of its tabs. A replica is retired when it loses its storage, when one of its operations is rejected, when its user signs out and when another user signs in, and what replaces it is a new replica.
_Avoid_: Device, client, tab, session

**Operation**:
One recorded change to a trip, made by one replica and attributed to one user.
_Avoid_: Edit, event, message, update

**Acknowledged**:
Said of an operation that has been durably stored on behalf of the group. An acknowledged operation is never lost.
_Avoid_: Saved, synced, confirmed

**Pending**:
Said of an operation that exists only on the replica that made it.
_Avoid_: Unsaved, queued, dirty

**Rejected**:
Said of an operation refused when it arrived because its author lacked the right to make it, or because the trip was full. It never becomes part of the trip.
_Avoid_: Failed, conflicted

**Snapshot**:
A trip saved together with which operations it covers, so that a replica can start from it instead of from every operation. It is never the only copy of an operation.
_Avoid_: Backup, checkpoint, export

**Superseded**:
Said of a value replaced by a later one for the same field. It is no longer shown on the trip but remains in history.
_Avoid_: Lost, overwritten

**History**:
The record of acknowledged operations on a trip, from which superseded values and deleted stops can be recovered.
_Avoid_: Log, audit trail
