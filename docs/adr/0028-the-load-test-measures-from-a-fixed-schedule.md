# The load test measures from a fixed schedule

The load test decides before a run when each operation is due. Latency runs from then until the last of the other members has received the operation. It does not run from when the operation was sent, and an editor never waits for the server before the next one. Otherwise a server that hangs would get fewer operations just then, and the wait would be missing from the numbers.

The target of 200 ms is judged on the last member and not on every delivery by itself, because an edit has reached the group only when everyone has it. The report has both.

All processes of the load generator run on one machine, whose monotonic clock they share. So nothing has to be corrected, but the two ends of a delivery can never be on different machines. When the servers are elsewhere, the way there and back is part of the number.

The editors are real connections with valid operations, but each merges only its own. With 100 editors on a trip, every operation would otherwise be merged 100 times on the machine that measures, and the generator would be the limit long before the servers. What a browser needs to merge is measured by the benchmark of the board.

## Consequences

The operations of an editor build on its own stops, never on those of others. For the server this makes no difference, because it checks references and never merges. How much a trip stores does depend on it, so that is measured on a separate trip whose editors do merge everything.

A generator that is too slow looks like a slow server. Each process therefore notes how late it makes operations and, every few milliseconds, how late it gets to anything at all. Of the latter the slowest process counts at each moment, because an operation has to reach the members of all of them. If a run misses the target and would not without that delay, or if a process used over 90% of a processor, the report blames the generator, and the search for the limit ends there. This compares percentiles and not single operations, so close to the target it is a judgement and not a proof.

On one machine the generator, the servers and the databases compete for the same processors. The limit found there is lower than with a machine for each, and the report names the machine and the processors that each container used.
