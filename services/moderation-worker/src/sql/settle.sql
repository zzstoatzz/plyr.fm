INSERT INTO plyr_moderation.rule_verdicts(subject_uri,opening_id,rule,verdict,mode,note,event_id)
VALUES ($1,$2,$3,$4,$5,$6,$7)
ON CONFLICT(subject_uri,opening_id) DO UPDATE SET
 rule=excluded.rule, verdict=excluded.verdict, mode=excluded.mode,
 note=excluded.note, event_id=excluded.event_id, created_at=now()
WHERE rule_verdicts.event_id IS NULL
