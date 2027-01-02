-- Null until the user chooses one. Others then see the part of their email before the @ (ADR 0037).
ALTER TABLE users ADD COLUMN display_name text;
