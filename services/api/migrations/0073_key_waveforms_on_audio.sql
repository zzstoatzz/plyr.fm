-- Waveforms describe the audio but were kept per record version, so editing a
-- track's title or description hid its waveform until the audio was
-- downloaded and measured again. Key them on the audio itself: the blob CID,
-- else the audioUrl for tracks without a blob.

ALTER TABLE plyr_index.track_waveforms ADD COLUMN audio_key TEXT;

UPDATE plyr_index.track_waveforms AS w
SET audio_key = COALESCE(v.audio_blob_cid, v.audio_url)
FROM plyr_index.track_records AS v
WHERE v.record_uri = w.record_uri AND v.record_cid = w.record_cid;
