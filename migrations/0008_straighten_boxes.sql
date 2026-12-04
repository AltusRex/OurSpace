-- A member's own accessibility choice (Settings): show every profile's boxes straight, ignoring
-- the tilt their owners gave them. Off by default.
ALTER TABLE users ADD COLUMN straighten_boxes INTEGER NOT NULL DEFAULT 0;
