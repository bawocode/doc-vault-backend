DROP TRIGGER IF EXISTS reminders_updated ON reminders;
DROP POLICY IF EXISTS owner ON reminders;
REVOKE ALL ON reminders FROM docvault_app, docvault_worker;
