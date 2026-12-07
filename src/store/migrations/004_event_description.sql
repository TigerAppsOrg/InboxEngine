-- Full event description for sources whose text lives on the event rather than on a message
-- (MyPrincetonU). Listserv events read their description from the joined message body.
ALTER TABLE events ADD COLUMN IF NOT EXISTS description text;
