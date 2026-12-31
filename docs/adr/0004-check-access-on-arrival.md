# Access is checked when operations arrive

The server checks a member's role when an operation reaches it, not when the operation was made. Edits made offline before a revocation are therefore rejected if they arrive after it. The replica discards them, reloads the trip as the group sees it, and offers its user an export of what was not accepted. Honouring edits made "before" the revocation would mean trusting a clock controlled by the person who was removed.

## Consequences

The first rejection retires the replica ID, and the user carries on as a new replica. Rejected operations leave a hole in the replica's sequence, and since sequences are gapless (ADR 0002), other replicas would otherwise wait forever for operations that will never come.
