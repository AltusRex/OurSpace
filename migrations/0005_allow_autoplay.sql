-- A member's own "Allow autoplay" choice (Settings). On by default, in the spirit of MySpace:
-- profiles play music or videos on their own for every member who hasn't turned it off, but only
-- boxes whose owner asked for it. Existing members get it on too.
ALTER TABLE users ADD COLUMN allow_autoplay INTEGER NOT NULL DEFAULT 1;
