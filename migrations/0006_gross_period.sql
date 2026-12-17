-- Existing contributions remain linked to one payslip.
ALTER TABLE gross_contributions ADD COLUMN date_to TEXT
  CHECK (date_to IS NULL OR (date_to >= payroll_date AND income_id IS NULL));

-- NULL keeps automatic detection for historical and imported income.
ALTER TABLE incomes ADD COLUMN apply_gross INTEGER CHECK (apply_gross IN (0,1));
