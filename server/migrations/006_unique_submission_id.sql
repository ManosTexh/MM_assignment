DELETE FROM leads
WHERE submission_id IS NOT NULL
  AND id NOT IN (
    SELECT MIN(id)
    FROM leads
    WHERE submission_id IS NOT NULL
    GROUP BY submission_id
  );

CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_submission_id_unique
  ON leads(submission_id)
  WHERE submission_id IS NOT NULL;
