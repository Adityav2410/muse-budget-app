-- This step once pointed one test copy at its own workbook. A copy's workbook
-- belongs to that copy alone and is saved by Setup, never by a migration, so
-- the step now does nothing. It stays in the list because copies that already
-- ran it have it in their journal.
SELECT 1;
