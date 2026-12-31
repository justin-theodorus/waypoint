# An outdated app sends but does not receive

Every hello says the newest operation format that the app can read (ADR 0009). As long as a trip has nothing newer, an app with an older format works as usual. Once an app lacks a newer operation, the server sends it no operations at all and says that an update is needed. It does not send the older ones among them, because the trip would then show some changes of a moment and leave out others.

The connection stays open. The app sends what is pending, the server stores it, and only when all of it is acknowledged does the app ask the person to update. They can also go on editing, and others get those changes. We could have ended the connection, but then someone back from weeks offline would have to update before anyone saw their work, and might not have the network for that.

## Consequences

A snapshot says the format of the app or server that made it, which may be newer than any operation in it. An app that cannot read the snapshot gets the operations instead.

A message between servers says the newest format in it, because a server passes on text without reading it.

`core/vectors/formats` has a file for each format there has been, with every kind of change in it. Both cores and the server must read all of them, and a file is never changed or removed.

A new format takes two releases. All servers must be able to read it before the first app writes it, because a server refuses what it cannot read, and the app would then drop those changes (ADR 0004).
