# Delete wins over concurrent edits, with restore

When one member deletes a stop while another edits or moves it, the stop stays deleted. Concurrent operations on it are still recorded, so restoring it from history brings those changes back too. Letting edits win would protect more work by default, but deleted stops would reappear each time someone reconnected.
