# Signing out leaves nothing in the browser

Someone who signs out may be at a computer that is not theirs. So signing out deletes everything that the browser keeps of them: their trips with all operations, the list of trips, the names of members, the changes that were not accepted, who they are and a sign-in code that is still being waited for. An expired session keeps all of that (ADR 0020), because nobody has asked for it to go.

The server comes first. Only it can end the session, because no page can read or delete the cookie. If it does not answer, nothing is deleted, and the board says so. Deleting first would leave a cookie behind that brings all trips back. Ending a session that is already over works too, so signing out can be repeated whatever became of the first attempt.

Changes that exist only in this browser are lost with the rest. If there are any, the board says to how many trips they belong and asks first. If there are more trips by the time the user agrees, or a change is made after that, they did not agree to it. So the browser then deletes nothing and the board asks again.

Another tab may still have the trip in memory and could save it again, perhaps long after, when a phone wakes it up. Telling the tabs is not enough, because a sleeping one does not listen. So each sign-out also saves a new random mark. Every page remembers the mark that it found when it was loaded, and compares it at the start of each transaction. If it is a different one, the transaction does nothing and the page is loaded again. The mark says nothing about who signed out.

The connections of the session end on every server. A session never comes back, so the message between servers can simply name its hash, unlike one about a role, which has to be read again (ADR 0014). If the message gets lost, the regular comparison with Postgres finds that the session is gone (ADR 0017). A connection that is just joining a trip locks the session until it is in the room, so the message cannot miss it.

## Consequences

Before asking the server, the browser notes that the user is signing out. If the page is closed in the middle, the next page of Waypoint finishes it, or another tab that notices that the session is over. Until then it shows no trips, because the next person may be in front of it. If the server does not answer, it says so and offers to try again. It offers no way back to the trips, because anyone in front of it could take it.

The note is removed when the page that the user signs out in gets no answer, because they are told and may go on. It is also removed by every change, which shows that they did.

The replica is retired (ADR 0013). Signing in again makes a new one and gets the trips from the server.

What another user has pending in the same browser stays. It was made under their name, and they have not signed out.

The service worker still has the app itself, which holds no trips. What belongs to the browser is out of reach: the addresses in its history, which contain the IDs of trips but open nothing without signing in, pieces of the base map in its cache, and files that the user saved.
