-- A member's own "Allow autoplay" choice (Settings). Off by default: profiles only play music or
-- videos on their own for members who turned it on, and only boxes whose owner asked for it.
ALTER TABLE users ADD COLUMN allow_autoplay INTEGER NOT NULL DEFAULT 0;
