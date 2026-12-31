# Roles live outside the CRDT

Members, roles and invites are ordinary Postgres rows that only change online, while everything on the trip itself is in the CRDT. Access needs one authoritative answer at the moment an operation arrives, and a merged, eventually consistent role could let a removed member's offline edits restore their own access.
