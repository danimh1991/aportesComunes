CREATE TABLE balance_version (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision TEXT NOT NULL
);
INSERT INTO balance_version VALUES (1, 'initial');

CREATE TABLE balance_records (
  kind TEXT NOT NULL CHECK (kind IN ('summaries','pending','recent','rules')),
  payload TEXT NOT NULL CHECK (json_valid(payload))
);
CREATE INDEX balance_retention ON balance_records(kind, json_extract(payload,'$.date'));
