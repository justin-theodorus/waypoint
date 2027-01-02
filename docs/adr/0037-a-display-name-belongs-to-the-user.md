# A display name belongs to the user, and replicas read it when they connect

A user can choose the name that others see. It is a column of the user in Postgres, next to their email, and not part of any trip. As an operation it would have to be made on every trip again, would need an author with the right to edit, which viewers do not have, and would stay in the history for ever. Operations and presence keep naming their author by user ID only. So a new name also shows on everything that the user did before.

The board asks for the names of all members with each connection, as it did before, and an open Share panel now does too. Nobody is told when a name changes, so others see it at the latest when they open the trip or connect again. A message to every server and trip of the user would be one more that can get lost, for something that hardly ever changes.

Until someone chooses a name, the server gives the others the part of their email before the @, as before. In its answers to the user and to owners, `display_name` is left out then. Only the owner of a trip gets full emails, and the Share panel always shows them, because two people may have the same name.

The server refuses a name with more than 40 characters, spaces around it, line breaks, control characters or the characters that turn the direction of the text, and one with nothing to see. It counts code points, so that names count the same in every script. The board checks the same first, to say what is wrong. Letters that are written from right to left do not need the refused characters. Where a name is part of a sentence that the board builds from several parts, it stands in an element of its own (`bdi`), so that it does not turn the words around it.

The request names the user whose name it is, and the server refuses it with status 401 if someone else is signed in. Otherwise a tab that missed a change of user would name the wrong person. The board answers a 401 by asking who is signed in, so that tab then shows their trips.

## Consequences

Two tabs or browsers of the same user can show different names until each has asked the server again. One that asked before the name was changed may also save the old one for a while.

The name is saved in the browser with who signed in last, and those of others with each trip, so both show without a connection and signing out deletes them (ADR 0035).

Servers from before this change go on during an update. They do not read the new column, and answer with the part of the email until they are replaced. A board from before this change shows chosen names too, because the server puts them where the part of the email was. It has no way to choose one, and its Share panel shows only emails.
