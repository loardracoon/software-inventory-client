-- Runtimes and database servers: Java, PHP, Node.js, Apache Tomcat, Apache HTTP Server, MariaDB, MySQL, PostgreSQL,
-- MongoDB and Oracle Database, also when they were installed by hand, unpacked from an archive or run in a container.
-- The query returns evidence rows with the same columns on both platforms (evidence, name, path, version, ports,
-- detail); _shared/runtimes.ts groups them into one installation per product and install home. Installations are
-- programs of the source "runtime" in the domain "runtimes", so the screens, classification, policy, CVE and
-- end-of-life checks treat them like other programs. docs/queries.md › inv.runtimes explains each part.
--
-- Privacy: the query never returns a whole command line or environment (they can hold passwords). It extracts only
-- the Tomcat home (-Dcatalina.home), the jar or war a JVM runs (-jar), the PHP-FPM configuration file and the
-- PostgreSQL data folder (-D).
--
-- macOS has no runtimes query yet. Validated live on Dec 5, 2026: Ubuntu 22.04 and Amazon Linux 2023 servers of the
-- lab tenant (Apache, OpenJDK and Corretto 17, PHP 8.1.0 built from source, Tomcat 9.0.30 from the tarball), and the
-- Windows SQL on a Windows 11 computer without runtimes (no error, no rows).

alter table public.installations drop constraint installations_domain_check;
alter table public.installations add constraint installations_domain_check
  check (domain in ('programs', 'extensions', 'ide_extensions', 'packages', 'runtimes'));

insert into public.query_catalog (domain, platform, version, name, required_tables, sql) values

('runtimes', 'windows', 1, 'inv.runtimes', '{processes,file,listening_ports,services,programs,registry}', $q$
SELECT 'process' AS evidence, p.name, p.path, f.product_version AS version,
       group_concat(DISTINCT l.port) AS ports,
       coalesce(regex_match(p.cmdline, '-Dcatalina\.home="?([^"]+?)"?\s', 1), regex_match(p.cmdline, '-jar\s+"?([^"\s]+)', 1),
                regex_match(p.cmdline, '\s-D\s*"?([^"]+?)"?(\s|$)', 1)) AS detail
FROM processes p
LEFT JOIN file f ON f.path = p.path
LEFT JOIN listening_ports l ON l.pid = p.pid AND l.port > 0
WHERE lower(p.name) IN ('java.exe', 'javaw.exe', 'php.exe', 'php-cgi.exe', 'node.exe', 'httpd.exe', 'postgres.exe', 'mysqld.exe',
                        'mariadbd.exe', 'mongod.exe', 'oracle.exe', 'tnslsnr.exe')
   OR lower(p.name) LIKE 'tomcat%.exe'
GROUP BY p.name, p.path, CASE WHEN lower(p.name) IN ('java.exe', 'javaw.exe') THEN p.cmdline END
UNION ALL
SELECT 'file', f.filename, f.path, f.product_version, NULL, f.file_version
FROM file f
WHERE f.path LIKE 'C:\Program Files\%\%\bin\java.exe' OR f.path LIKE 'C:\Program Files (x86)\%\%\bin\java.exe'
   OR f.path LIKE 'C:\Program Files\Apache Software Foundation\%\lib\catalina.jar'
   OR f.path LIKE 'C:\php%\php.exe' OR f.path LIKE 'C:\tools\php%\php.exe' OR f.path LIKE 'C:\Program Files\PHP\%\php.exe'
   OR f.path LIKE 'C:\xampp\php\php.exe' OR f.path LIKE 'C:\Program Files\nodejs\node.exe'
   OR f.path LIKE 'C:\Program Files\PostgreSQL\%\bin\postgres.exe' OR f.path LIKE 'C:\Program Files\MariaDB %\bin\mariadbd.exe'
   OR f.path LIKE 'C:\Program Files\MariaDB %\bin\mysqld.exe' OR f.path LIKE 'C:\Program Files\MySQL\%\bin\mysqld.exe'
   OR f.path LIKE 'C:\Program Files\MongoDB\Server\%\bin\mongod.exe'
   OR f.path LIKE 'C:\app\%\product\%\%\bin\oracle.exe' OR f.path LIKE 'C:\oracle\product\%\%\bin\oracle.exe'
   OR f.path LIKE 'C:\Apache24\bin\httpd.exe'
UNION ALL
SELECT 'service', s.name, s.path, NULL, NULL, s.status
FROM services s
WHERE regex_match(lower(s.name), '^(tomcat|postgresql|mariadb|mysql|mongodb|oracleservice|oracleora.*tnslistener|apache|php)', 0) IS NOT NULL
UNION ALL
SELECT 'package', g.name, g.install_location, g.version, NULL, g.publisher
FROM programs g
WHERE regex_match(lower(g.name), '(java|jdk|jre|temurin|corretto|zulu|php|node\.js|tomcat|mariadb|mysql server|postgresql|mongodb|oracle database|apache http)', 0) IS NOT NULL
UNION ALL
SELECT 'registry', r.name, r.data, NULL, NULL, r.key
FROM registry r
WHERE r.key LIKE 'HKEY_LOCAL_MACHINE\SOFTWARE\ORACLE\KEY_%' AND r.name IN ('ORACLE_HOME', 'ORACLE_SID');
$q$),

('runtimes', 'linux', 1, 'inv.runtimes', '{processes,file,listening_ports,systemd_units,deb_packages,rpm_packages,docker_containers}', $q$
SELECT 'process' AS evidence, p.name, p.path, NULL AS version,
       group_concat(DISTINCT l.port) AS ports,
       coalesce(regex_match(p.cmdline, '-Dcatalina\.home=(\S+)', 1), regex_match(p.cmdline, '-jar\s+(\S+)', 1),
                regex_match(p.cmdline, '\((/[^)]+\.conf)\)', 1), regex_match(p.cmdline, '\s-D\s*(\S+)', 1)) AS detail
FROM processes p
LEFT JOIN listening_ports l ON l.pid = p.pid AND l.port > 0
WHERE p.name IN ('java', 'node', 'nodejs', 'httpd', 'apache2', 'mariadbd', 'mysqld', 'postgres', 'mongod', 'tnslsnr')
   OR p.name LIKE 'php%' OR p.name LIKE 'ora_pmon_%'
GROUP BY p.name, p.path, CASE WHEN p.name = 'java' THEN p.cmdline END
UNION ALL
SELECT 'file', f.filename, f.path, NULL, NULL, f.type
FROM file f
WHERE f.path LIKE '/usr/lib/jvm/%/bin/java' OR f.path LIKE '/usr/java/%/bin/java' OR f.path LIKE '/opt/%/bin/java'
   OR f.path LIKE '/opt/%/%/bin/java' OR f.path LIKE '/usr/local/%/bin/java'
   OR f.path LIKE '/opt/%/lib/catalina.jar' OR f.path LIKE '/usr/local/%/lib/catalina.jar' OR f.path LIKE '/usr/share/tomcat%/lib/catalina.jar'
   OR f.path LIKE '/usr/bin/php%' OR f.path LIKE '/usr/sbin/php-fpm%' OR f.path LIKE '/opt/remi/%/root/usr/bin/php'
   OR f.path LIKE '/home/%/.nvm/versions/node/%/bin/node' OR f.path LIKE '/root/.nvm/versions/node/%/bin/node' OR f.path LIKE '/opt/%/bin/node'
   OR f.path LIKE '/usr/lib/postgresql/%/bin/postgres' OR f.path LIKE '/usr/pgsql-%/bin/postgres'
   OR f.path LIKE '/u01/app/oracle/product/%/%/bin/oracle' OR f.path LIKE '/opt/oracle/product/%/%/bin/oracle'
   OR f.path IN ('/usr/bin/node', '/usr/local/bin/node', '/usr/local/bin/php', '/usr/bin/postgres', '/usr/sbin/mariadbd',
                 '/usr/sbin/mysqld', '/usr/libexec/mariadbd', '/usr/libexec/mysqld', '/usr/bin/mongod', '/usr/sbin/httpd', '/usr/sbin/apache2')
UNION ALL
SELECT 'installer', f.filename, f.path, NULL, NULL, f.type
FROM file f
WHERE (f.path LIKE '/tmp/%' OR f.path LIKE '/root/%' OR f.path LIKE '/opt/%' OR f.path LIKE '/usr/local/%'
       OR f.path LIKE '/usr/local/src/%' OR f.path LIKE '/usr/src/%' OR f.path LIKE '/home/%/%')
  AND regex_match(f.filename, '^(php|apache-tomcat|node|jdk|openjdk|mariadb|postgresql|mongodb-linux-[a-z0-9_]+)-v?[0-9]+(\.[0-9]+)+', 0) IS NOT NULL
UNION ALL
SELECT 'service', u.id, u.fragment_path, NULL, NULL, u.active_state
FROM systemd_units u
WHERE regex_match(u.id, '^(tomcat|php.*fpm|postgres|mariadb|mysql|mongod|oracle|httpd|apache2|pm2)', 0) IS NOT NULL
UNION ALL
SELECT 'package', d.name, NULL, d.version, NULL, 'deb'
FROM deb_packages d
WHERE d.status = 'install ok installed'
  AND regex_match(d.name, '^(openjdk-[0-9]+-(jre|jdk)|oracle-java|temurin-|java-[0-9.]+-amazon-corretto|zulu|php[0-9.]*(-cli|-fpm|-common)?$|libapache2-mod-php|nodejs$|tomcat[0-9]*$|mariadb-server|mysql-server|postgresql-[0-9]+$|mongodb-org-server|apache2$)', 0) IS NOT NULL
UNION ALL
SELECT 'package', r.name, NULL, r.version || '-' || r.release, NULL, 'rpm'
FROM rpm_packages r
WHERE regex_match(r.name, '^(java-[0-9.]+-(openjdk|amazon-corretto)(-headless)?$|jdk-[0-9]+|jre-|temurin-|zulu|php[0-9.]*(-cli|-fpm|-common)?$|nodejs[0-9]*$|tomcat[0-9]*$|mariadb[0-9]*-server$|mysql[0-9]*-server|postgresql[0-9]*-server$|mongodb-org-server|httpd$)', 0) IS NOT NULL
UNION ALL
SELECT 'container', c.name, c.image, NULL, NULL, c.state FROM docker_containers c;
$q$);

-- Trim the leading and trailing newlines left by the dollar quotes.
update public.query_catalog set sql = btrim(sql, E'\n ') where name = 'inv.runtimes';
