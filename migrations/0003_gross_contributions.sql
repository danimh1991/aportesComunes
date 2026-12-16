CREATE TABLE gross_contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  year INTEGER NOT NULL REFERENCES years(year) ON DELETE CASCADE,
  payroll_date TEXT NOT NULL,
  concept TEXT NOT NULL,
  person_id INTEGER NOT NULL REFERENCES people(id),
  destination_id INTEGER NOT NULL REFERENCES destinations(id),
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  saving_bps INTEGER NOT NULL CHECK(saving_bps BETWEEN 0 AND 10000)
);
CREATE INDEX idx_gross_year ON gross_contributions(year, payroll_date DESC);
