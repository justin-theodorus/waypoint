# Access is checked when operations arrive

The server checks a member's role when an operation reaches it, not when the operation was made. Edits made offline before a revocation are therefore rejected if they arrive after it. The replica discards them, reloads the trip as the group sees it, and offers its user an export of what was not accepted. Honouring edits made "before" the revocation would mean trusting a clock controlled by the person who was removed.

## Consequences

The first rejection retires the replica ID, and the user carries on as a new replica. Rejected operations leave a hole in the replica's sequence, and since sequences are gapless (ADR 0002), other replicas would otherwise wait forever for operations that will never come.

The browser keeps the list of what was not accepted until its user discards it, whether or not they save it as a file. It is written in the transaction that drops those changes from the copy, so nothing can come between the two. The list is in words and not in operations, because the trip that would explain those may be gone.

A trip that is full rejects operations in the same way, with a reason that the list then shows (ADR 0034).

Someone who is still a member keeps the rest of their copy, also if the connection is lost right then. Only a replica that sent something no working replica sends starts from nothing, because the rest may be wrong too. If they have no access any more, the server says the same whether they were removed or the trip was deleted, and the browser deletes everything it has of the trip. That happens when the trip is opened, when the browser has something to send to it, or when the list of the user's trips, which every page asks for, comes without it. That list only says which trips to ask about. What deletes a copy is the server's answer about the trip itself, given to the same user, because a list may be old or saved. Until then the copy stays, also when the session has expired.
