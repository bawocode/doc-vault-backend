ALTER TABLE users DROP CONSTRAINT IF EXISTS users_plan;
DROP TRIGGER IF EXISTS purchases_updated ON purchases;
DROP POLICY IF EXISTS owner ON purchases;
REVOKE ALL ON purchases FROM docvault_app, docvault_maint;
