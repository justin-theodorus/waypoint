# Fugue for ordered lists

Days in a trip, stops in a day and stops in Ideas are ordered by Fugue. RGA is better known, but it can interleave runs that two people insert back to front, and repeatedly adding stops at the top of a day is exactly that. FugueMax gives the stronger non-interleaving guarantee, but its extra complexity is not worth it for lists this short.

## Consequences

A place has the ID of the operation that made it and hangs from the left or right of another place. A move makes a new place and leaves the old one empty, and empty places are never removed, because places from replicas that are still offline may hang from them.

Each day has its own list of stops, and so has Ideas. Ideas are read as their own list followed by the stops of deleted days, in the order those days had before any moves, so that moving a day never reorders Ideas. A stop that someone puts between those takes a place in the deleted day's list but belongs to Ideas, so it shows exactly where it was put and stays in Ideas when the day is restored.
