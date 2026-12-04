-- A durable delivery key and expiring claim coordinate immediate delivery and the recovery job.
ALTER TABLE feedback ADD COLUMN export_key TEXT;
ALTER TABLE feedback ADD COLUMN export_claimed_at INTEGER;
UPDATE feedback SET export_key = lower(hex(randomblob(16))) WHERE export_key IS NULL;
CREATE UNIQUE INDEX feedback_export_key ON feedback(export_key);
