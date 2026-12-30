-- Keep payment_date as the start column for compatibility with the deployed Worker.
ALTER TABLE direct_contributions ADD COLUMN date_to TEXT
  CHECK (date_to IS NULL OR payment_date <= date_to);
