-- Small facts about the installation itself, one row each.
--
-- The first is which bootstrap password was last applied. The administrator in
-- the environment was being reset on every boot - and on Render the variables
-- are always set, so every deploy put the password back to the one in the
-- dashboard and signed that administrator out. Remembering what was applied is
-- what lets "set it again to get back in" mean a new value, rather than every
-- restart.
CREATE TABLE IF NOT EXISTS app_meta (
  name  TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
