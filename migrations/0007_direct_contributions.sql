CREATE TABLE direct_contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL REFERENCES years(year) ON DELETE CASCADE,
  payment_date TEXT NOT NULL,
  concept TEXT NOT NULL,
  person_id INTEGER NOT NULL REFERENCES people(id),
  destination_id INTEGER NOT NULL REFERENCES destinations(id),
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  income_id INTEGER REFERENCES incomes(id) ON DELETE SET NULL
);
CREATE INDEX idx_direct_year ON direct_contributions(year, payment_date, id);
