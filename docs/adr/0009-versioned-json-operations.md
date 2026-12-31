# Versioned JSON operations

Operations are JSON with integers only and lowercase hexadecimal IDs, and each one carries a format version. JSON is larger than a binary format, but the Python and TypeScript cores share test vectors that people need to read. Floats and non-ASCII IDs are banned because the two languages can print or sort them differently, which would break convergence. A binary format is worth revisiting only if measured sizes call for it.

## Consequences

An installed app can return after weeks offline with old code, so the server accepts every older format version forever. An outdated app must update before it receives newer operations.
