-- Journals are encrypted with a key that only the writer's own journal password can open.
-- The key is never stored by itself, so a forgotten password can't be reset.
CREATE TABLE journal_keys(
  person_id INTEGER REFERENCES people(id) ON DELETE CASCADE, user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  salt TEXT NOT NULL, wrapped TEXT NOT NULL, proof TEXT NOT NULL);
CREATE UNIQUE INDEX journal_keys_owner ON journal_keys(coalesce(person_id,0), coalesce(user_id,0));
ALTER TABLE journal ADD COLUMN sealed TEXT;
