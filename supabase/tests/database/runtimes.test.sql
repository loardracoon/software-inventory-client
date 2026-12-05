-- Runtimes and database servers: the inv.runtimes queries and their installations (domain runtimes).
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
-- Start from an empty app inside this transaction so data from local use cannot leak into the
-- assertions; the final rollback restores everything.
select set_config('app.audit_purge', 'on', true);
truncate public.tenants, public.software_titles, public.sophos_connection, public.audit_log,
  public.dictionary_cache, public.hub_submissions cascade;
delete from public.profiles;
delete from vault.secrets where name = 'sophos_client_secret';
delete from public.maintenance_state;

select plan(9);

-- Catalog -----------------------------------------------------------------------------------------
select results_eq(
  $$select platform::text, domain::text, version from public.query_catalog where name = 'inv.runtimes' order by 1$$,
  $$values ('linux', 'runtimes', 1), ('windows', 'runtimes', 1)$$,
  'Windows and Linux have a runtimes query');
select is(
  (select required_tables from public.query_catalog where name = 'inv.runtimes' and platform = 'linux'),
  '{processes,file,listening_ports,systemd_units,deb_packages,rpm_packages,docker_containers}'::text[],
  'the Linux query lists the tables it reads');
-- The command line is read only inside regex_match() (one extracted value) and to tell JVMs apart in GROUP BY.
select is(
  (select count(*)::int from public.query_catalog
   where name = 'inv.runtimes'
     and replace(replace(sql, 'regex_match(p.cmdline', ''), 'THEN p.cmdline END', '') ~* 'cmdline'),
  0, 'no query returns a whole command line');

-- Ingest ------------------------------------------------------------------------------------------
insert into public.tenants (id, sophos_tenant_id, name, id_type) values
  ('10000000-0000-0000-0000-00000000000a', 'sophos-a', 'Tenant A', 'tenant');
insert into public.computers (id, tenant_id, sophos_endpoint_id, hostname, platform) values
  ('20000000-0000-0000-0000-0000000000a4', '10000000-0000-0000-0000-00000000000a', 'ep-l1', 'L1', 'linux');

create function pg_temp.ingest(p_at timestamptz, p_items jsonb) returns text language plpgsql as $$
declare v_run uuid; v_raw uuid;
begin
  insert into public.query_runs (tenant_id, provider, domain, platform, query_version, status)
  values ('10000000-0000-0000-0000-00000000000a', 'live_endpoint_search', 'runtimes', 'linux', 1, 'finished') returning id into v_run;
  insert into public.raw_results (tenant_id, run_id, computer_id, rows, row_count, query_id, received_at)
  values ('10000000-0000-0000-0000-00000000000a', v_run, '20000000-0000-0000-0000-0000000000a4', '[]', 0,
          (select id from public.query_catalog where name = 'inv.runtimes' and platform = 'linux'), p_at)
  returning id into v_raw;
  return public.ingest_snapshot(v_raw, jsonb_build_object('items', p_items, 'content_hash', md5(p_items::text))) ->> 'outcome';
end $$;
create function pg_temp.tomcat(p_version text, p_running boolean) returns jsonb language sql as $$
  select jsonb_build_object(
    'title', jsonb_build_object('kind', 'program', 'source', 'runtime', 'match_key', 'tomcat', 'canonical_name', 'Apache Tomcat',
                                'vendor', 'Apache Software Foundation', 'external_id', 'tomcat', 'description', null),
    'scope_key', '/opt/tomcat', 'username', null, 'version', p_version, 'path', '/opt/tomcat',
    'attrs', jsonb_build_object('product', 'tomcat', 'version_source', 'installer', 'running', p_running, 'ports', jsonb_build_array(8080)),
    'row_hash', md5('tomcat' || p_version || p_running::text));
$$;

select is(pg_temp.ingest('2026-12-05 13:00Z', jsonb_build_array(pg_temp.tomcat('9.0.30', true))), 'baseline',
  'the first runtimes collection is a baseline');
select results_eq(
  $$select i.domain::text, t.kind::text, t.source, i.version, i.attrs ->> 'version_source'
    from public.installations i join public.software_titles t on t.id = i.title_id where i.valid_to is null$$,
  $$values ('runtimes', 'program', 'runtime', '9.0.30', 'installer')$$,
  'a runtime is a program of the source runtime in the domain runtimes');

select is(pg_temp.ingest('2026-12-12 13:00Z', jsonb_build_array(pg_temp.tomcat('9.0.30', false))), 'diff',
  'a later collection is applied');
select is((select count(*)::int from public.change_events where domain = 'runtimes' and change = 'updated'), 1,
  'a runtime that stops is a change');
select is(pg_temp.ingest('2026-12-19 13:00Z', '[]'::jsonb), 'diff', 'a collection without the runtime is applied');
select is((select count(*)::int from public.installations where domain = 'runtimes' and valid_to is null), 0,
  'a runtime that is gone closes its row and keeps the history');

select * from finish();
rollback;
