-- Runtimes and database servers (inv.runtimes). ALTER TYPE ADD VALUE cannot share a transaction with code that uses
-- the value, so it lives alone; see 20261205100100_runtimes_query.sql.
alter type public.inventory_domain add value if not exists 'runtimes';
