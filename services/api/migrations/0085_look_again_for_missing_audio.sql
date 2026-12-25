-- The waveform prober now tells a file that is gone (404) from a host that
-- doesn't serve ranges. Rows from before call both RangeUnsupported and wait up
-- to a week: look again in half an hour, when the new prober is running.
-- Way back: none needed, a row only waits for its next try.
UPDATE plyr_index.track_waveforms
SET next_attempt_us = LEAST(next_attempt_us, (extract(epoch FROM statement_timestamp()) * 1000000)::bigint + 1800000000)
WHERE levels IS NULL AND last_error = 'RangeUnsupported';
