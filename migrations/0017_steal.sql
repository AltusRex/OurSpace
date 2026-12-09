-- "Steal this!": visitors may copy a box from a profile into their own My boxes. On unless the
-- owner switches it off in Settings (a single box can also opt out, in the layout itself).
ALTER TABLE profiles ADD COLUMN allow_steal INTEGER NOT NULL DEFAULT 1;
