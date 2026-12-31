SELECT EXISTS (
  SELECT 1 FROM plyr_index.account_label_policies
  WHERE owner_did = $1 AND operator_labels ? 'ai'
    AND (expires_at_us IS NULL OR expires_at_us > (extract(epoch FROM clock_timestamp()) * 1000000)::bigint)
)
