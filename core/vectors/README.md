# Test vectors

The Python and TypeScript cores must both pass these files, so that they merge every trip the same way. A change to how the core merges, or to the operation format, changes both cores and these files together.

`core/python/tests/test_vectors.py` and `core/typescript/tests/vectors.test.ts` run them. They read every file in `trips`, so a new one there needs no code.

| File | Contents |
| --- | --- |
| `trips/*.json` | Operations and the trip they must give |
| `operations.json` | The exact text of operations, without spaces between keys and values |
| `refused-operations.json` | A valid operation, and replacements for its keys that make it invalid |
| `refused-snapshots.json` | The same for snapshots |
| `restamped-operations.json` | Pending operations, the server's clock, and the timestamps they must get |
| `formats/<version>.json` | A trip in each operation format there has been |

## Trips

Each file is one scenario with a `description` and `steps`. One replica takes the steps in order. In each step it receives the operations in `receive`, in that order, and must then show exactly `trip` and `version_vector`. After every step, a replica that starts from its snapshot must show the same. Another replica receives all the operations backwards, each one twice, and must end with the same result.

- Operations are written as they are sent. No operation comes from replica `f`, because the tests read with it.
- `trip` states everything a trip shows, so that nothing unexpected goes unnoticed. When trips gain a part, add it to `trip_to_json` and `tripToJson` in the tests and to every `trip` here.
- `deleted` in a step states everything that is deleted, by kind. A kind that is left out has nothing deleted, and so has a step without `deleted`.
- A file can have `start_from`, the snapshot that both replicas start from.
- A step can have `snapshot`, which the replica must then write. The order of its operations depends on when they arrived, so it is ignored for the replica that receives them backwards.

Work out the expected trip from the rules in [docs/adr](../../docs/adr), not by copying what a core returns.

Python refuses integers written as `1.0` or `1e3`. JavaScript cannot tell them from `1` and `1000`, so no vector has them.

## Formats

Each file in `formats` has the same form as a trip, and every kind of change that its format has. Never edit or remove one: apps that write that format may come back at any time, and both cores and the server must still read it. A new format gets a new file.
