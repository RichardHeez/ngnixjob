ALTER TABLE people ADD COLUMN address TEXT NOT NULL DEFAULT '';
-- An event with check-in has its own service, so attendance works the same way.
ALTER TABLE services ADD COLUMN event_id INTEGER UNIQUE REFERENCES events(id) ON DELETE SET NULL;
