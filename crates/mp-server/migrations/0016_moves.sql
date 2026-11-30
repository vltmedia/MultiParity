-- Moves and renames. A change that deletes one path and adds another with the same content
-- records it as a move: the added row names where the file came from, the deleted row where it
-- went. History and tags follow the file through it.
ALTER TABLE change_files ADD COLUMN moved_from TEXT, ADD COLUMN moved_to TEXT;
