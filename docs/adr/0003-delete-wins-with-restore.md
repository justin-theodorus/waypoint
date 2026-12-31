# Delete wins over concurrent edits, with restore

When one member deletes a stop while another edits or moves it, the stop stays deleted. Concurrent operations on it are still recorded, so restoring it from history brings those changes back too. Letting edits win would protect more work by default, but deleted stops would reappear each time someone reconnected.

## Consequences

Deleting and restoring write one last-writer-wins value, so of a restore and a concurrent delete the later one wins. Moves do not touch that value, whatever their timestamps.
