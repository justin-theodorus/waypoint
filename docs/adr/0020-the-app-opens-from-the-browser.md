# The app opens from the browser and asks the server afterwards

A service worker keeps the built board in the browser, and IndexedDB keeps who signed in last and their list of trips next to the trips themselves. Waypoint opens from these at once and asks the server meanwhile whether the session is still good. Asking first would leave someone without a network, or with a very slow one, in front of an empty page.

An expired session therefore ends only the syncing. The board keeps showing the trips and accepts changes, which stay pending and show in every tab (ADR 0018), and asks the person to sign in next to them. For this to hold on a connection that is already open, the server closes it when its session expires.

When the server is reached, the board also saves a copy of every trip on the list, not only of those that were opened. Someone who installs the app the evening before a flight finds all of them on board.

The browser also remembers for ten minutes that a sign-in code was sent, because a phone may close the app while its owner reads the email. What it keeps is of no use without the code.

A new version is downloaded in the background and starts only when the person agrees, or when every tab has been closed. It then reloads all tabs together, because a newer version may change the database in a way that an older one cannot read. Pending operations are in the database (ADR 0013), so a reload does not touch them. Text in an open form would be lost, which is why it asks.

## Consequences

Until they sign out, anyone who opens the browser profile sees the trips of whoever signed in last, also after their session has expired. Signing out deletes the trips (ADR 0035). When someone else signs in, their own trips are shown instead (ADR 0013).

Safari deletes what a site has saved after seven days of use without a visit, unless the app is installed. A tab warns about this while there are changes that cannot be sent. An installed app on an iPhone has storage of its own and does not get what is pending in the browser, so the warning says to send that first.

Other browsers may delete it when space runs out, unless they grant persistent storage. The board asks for that, and gives a similar warning if it is refused.
