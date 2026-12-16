ALTER TABLE gross_contributions ADD COLUMN saving_destination_id INTEGER REFERENCES destinations(id);
ALTER TABLE gross_contributions ADD COLUMN income_id INTEGER REFERENCES incomes(id) ON DELETE SET NULL;
UPDATE gross_contributions SET saving_destination_id = destination_id;
