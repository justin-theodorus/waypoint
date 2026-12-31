# An invite link is a secret for many people

One link can be posted in a group chat and used by everyone there, so it works any number of times until it expires, after 30 days at the latest, or is revoked. Whoever holds it can join, so it is treated as a secret: the database keeps only its hash, and it stands after the `#` in the address, which browsers do not send to servers or other sites.

Removing a member also revokes every link of the trip. Otherwise they could rejoin at once with the link they came by, or with any other they know of, even under another email.

## Consequences

The owner can copy a link only when creating it. A lost one is replaced by a new one.

A member who opens another link keeps the role they have. Only the owner changes roles.
