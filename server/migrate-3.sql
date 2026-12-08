DROP TABLE IF EXISTS curators;
DROP TABLE IF EXISTS ident;
UPDATE sessions SET juz = NULL;
UPDATE users SET role = '', cgroups = NULL WHERE role = 'curator';
