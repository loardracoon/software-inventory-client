# Queries used by Endpoint Inventory

This document lists every query that Endpoint Inventory sends to the computers, and explains what each one
collects and what the app does with the result. Read it to know exactly what leaves your computers, or to reuse a
query in your own Live Discover or Live Endpoint Query demo.

- [How the queries run](#how-the-queries-run)
- [All queries at a glance](#all-queries-at-a-glance)
- [Inventory queries](#inventory-queries): hardware, disks, programs, extensions, IDE extensions, packages, runtimes
- [Support queries](#support-queries): capability probe, online check
- [Versions](#versions)
- [What is collected and what is not](#what-is-collected-and-what-is-not)
- [Run a query by hand](#run-a-query-by-hand)
- [Add or change a query](#add-or-change-a-query)

## How the queries run

The queries are **osquery SQL** (a read-only SQL view of the operating system). Sophos Endpoint runs them on the
computer when Sophos Central sends them as a **Live Discover** query. The app never installs an agent of its own.

1. The **collector** (every 5 minutes) opens a weekly **cycle** for each tenant. The default is Monday at 10:00 in
   the time zone of the tenant. A retry runs every day at 11:00 for the computers that did not answer.
2. For each computer, the cycle makes **one task for each query of its platform** (the catalog below). Windows
   computers get 7 tasks, macOS computers 6 and Linux computers 8.
3. A task is **skipped** when the computer does not have a table that the query needs (the *capability probe*
   found it missing). The reason is shown in Settings › Queries.
4. The collector checks which computers are online, and sends the query only to those. One Live Discover **run** is
   **one query for a batch of up to 50 computers** (Scans › Schedule › *Computers per run*). It never sends the query to an offline computer.
5. The run uses the **Live Endpoint Search GraphQL API** (`createLiveDiscoverSession`, `endpointSessions`,
   `runLiveDiscoverQuery`). If it is not available, the app uses the older **Live Discover REST API**
   (`POST /live-discover/v1/queries/runs`). You choose it in Scans › Schedule › **Query provider**.
6. The collector reads the results in pages of 1,000 rows and gives them to the **normalizer**
   (`supabase/functions/_shared/normalize.ts`), which makes the inventory rows and the change history.

Limits that the collector keeps (the defaults for each tenant, editable by admins in Scans › Schedule): at most
**4 runs at the same time** (*Active runs at once*), **10 runs per minute** (*Runs per minute*), **1,000 runs per
day** (*Daily run limit*), with **20%** of them kept for retries and Scan now (*Daily reserve*). A run that does not
finish in **10 minutes** (*Cancel run after*) is cancelled, and its computers are tried again later.

The queries live in the database table `query_catalog` and **change only by migration**. Settings › Queries shows
them (read-only) with the number of tenants that can run each one.

## All queries at a glance

| Query name | Domain | Windows | macOS | Linux | Tables it needs | What it collects |
| --- | --- | :---: | :---: | :---: | --- | --- |
| `inv.hardware` | hardware | yes | yes | yes | `system_info`, `os_version`, `platform_info` | One row: model, serial number, CPU, memory, operating system, BIOS |
| `inv.disks` | disks | yes | yes | yes | `logical_drives` (Windows), `mounts` (macOS, Linux) | One row per disk or volume: type, size, free space |
| `inv.programs` | programs | yes (v2) | yes (v2) | no | `programs` (Windows), `apps` (macOS) | Installed programs |
| `inv.programs.deb` | programs | no | no | yes (v2) | `deb_packages` | Installed Debian and Ubuntu packages |
| `inv.programs.rpm` | programs | no | no | yes (v2) | `rpm_packages` | Installed Red Hat, Fedora and SUSE packages |
| `inv.extensions` | extensions | yes | yes | yes | `users`, `chrome_extensions`, `firefox_addons` | Browser extensions of every user |
| `inv.ide_extensions` | ide_extensions | yes | yes | yes | `users`, `vscode_extensions` | Visual Studio Code extensions of every user |
| `inv.packages` | packages | yes | yes | yes | Windows: `chocolatey_packages`, `npm_packages`, `python_packages`. macOS: `homebrew_packages`, `npm_packages`, `python_packages`. Linux: `npm_packages`, `python_packages` | Packages of Chocolatey, Homebrew, npm and pip |
| `inv.runtimes` | runtimes | yes | no | yes | Windows: `processes`, `file`, `listening_ports`, `services`, `programs`, `registry`. Linux: `processes`, `file`, `listening_ports`, `systemd_units`, `deb_packages`, `rpm_packages`, `docker_containers` | Java, PHP, Node.js, Tomcat, Apache, MariaDB, MySQL, PostgreSQL, MongoDB and Oracle Database, also installed by hand or in containers |
| `inv.capability_probe` | support | yes | yes | yes | `osquery_registry` | The list of osquery tables that the computer has |

The catalog has **21 rows** (7 for Windows, 6 for macOS, 8 for Linux). Linux has two program queries because
Debian-based and Red Hat-based systems keep their packages in different tables. A Linux computer runs both, and the
probe makes the one without its table be skipped.

## Inventory queries

Each section gives the SQL exactly as it is in the catalog (`supabase/migrations/20261026220000_query_catalog_v1.sql`),
the meaning of the columns, and how the normalizer turns the rows into inventory. The macOS and Linux versions keep
the **same column names as Windows**, so one normalizer serves all platforms.

### `inv.hardware`

All three platforms use the same SQL. The query returns **one row** that joins three single-row tables.

```sql
SELECT s.uuid AS hardware_uuid, s.hostname, s.hardware_vendor, s.hardware_model, s.hardware_serial,
       s.cpu_brand, s.cpu_physical_cores, s.cpu_logical_cores, s.physical_memory,
       o.name AS os_name, o.version AS os_version, o.build AS os_build, o.arch,
       p.vendor AS bios_vendor, p.version AS bios_version, p.date AS bios_date
FROM system_info s CROSS JOIN os_version o CROSS JOIN platform_info p;
```

| Column | Meaning |
| --- | --- |
| `hardware_uuid`, `hostname` | Hardware identifier and computer name |
| `hardware_vendor`, `hardware_model`, `hardware_serial` | Manufacturer, model and serial number |
| `cpu_brand`, `cpu_physical_cores`, `cpu_logical_cores`, `physical_memory` | Processor and memory (bytes) |
| `os_name`, `os_version`, `os_build`, `arch` | Operating system and architecture |
| `bios_vendor`, `bios_version`, `bios_date` | Firmware (BIOS or UEFI) |

**In the app:** all columns are stored together as one hardware item per computer (Computer page › Hardware). A
change in any value is recorded in the history.

### `inv.disks`

**Windows** reads the logical drives:

```sql
SELECT device_id, type, file_system, size, free_space, boot_partition FROM logical_drives;
```

**macOS** reads the mounted volumes of real devices:

```sql
SELECT device AS device_id, type, type AS file_system, blocks_size * blocks AS size,
       blocks_size * blocks_available AS free_space, path AS mount_point
FROM mounts WHERE device LIKE '/dev/%';
```

**Linux** does the same and leaves out read-only images:

```sql
SELECT device AS device_id, type, type AS file_system, blocks_size * blocks AS size,
       blocks_size * blocks_available AS free_space, path AS mount_point
FROM mounts WHERE device LIKE '/dev/%' AND type NOT IN ('squashfs', 'iso9660');
```

**In the app:** one hardware item for each disk, identified by `device_id`. `free_space` is stored but **not
tracked**: it changes at every scan, so it never creates a change event. A change of type, file system, size or boot
partition does.

### `inv.programs`, `inv.programs.deb`, `inv.programs.rpm`

All three return the same columns: `name`, `version`, `publisher`, `install_date`, `install_location`,
`identifying_number`. The value of each column depends on the platform.

**Windows** (`inv.programs`) reads the *Programs and Features* list:

```sql
SELECT name, version, publisher, install_date, install_location, identifying_number FROM programs;
```

**macOS** (`inv.programs`) reads the application bundles. The bundle identifier is the identifier of the program;
a bundle has no publisher or install date in this table:

```sql
SELECT name, bundle_short_version AS version, NULL AS publisher, NULL AS install_date,
       path AS install_location, bundle_identifier AS identifying_number
FROM apps;
```

**Linux, Debian and Ubuntu** (`inv.programs.deb`) reads the packages that are fully installed. The identifier is the
CPU architecture of the package:

```sql
SELECT name, version, maintainer AS publisher, NULL AS install_date, NULL AS install_location,
       arch AS identifying_number
FROM deb_packages WHERE status = 'install ok installed';
```

**Linux, Red Hat, Fedora and SUSE** (`inv.programs.rpm`) joins the version and the release:

```sql
SELECT name, version || '-' || release AS version, vendor AS publisher, install_time AS install_date,
       NULL AS install_location, arch AS identifying_number
FROM rpm_packages;
```

**In the app:**
- The title is identified by `name` and `publisher` (in lower case). The source is `programs` (Windows), `apps`
  (macOS), `deb` or `rpm` (Linux).
- If one title appears more than once on a computer, the **highest version** is kept, and the number of duplicates
  is stored.
- From **version 2**, the name loses its version and architecture, so "7-Zip 23.01 (x64)" and "7-Zip 26.05 (x64)"
  are one product, "7-Zip" (see [Versions](#versions)).
- A change of version, publisher or install location is recorded in the history.

### `inv.extensions`

All three platforms use the same SQL. It joins the extension tables of Chromium browsers (Chrome, Edge, Brave,
Vivaldi, Opera) and of Firefox to the list of users:

```sql
SELECT u.username, 'chromium' AS family, e.browser_type, e.profile, e.name, e.identifier, e.version,
       e.update_url, e.permissions, e.path
FROM users u CROSS JOIN chrome_extensions e USING (uid)
UNION ALL
SELECT u.username, 'firefox', 'firefox', NULL, f.name, f.identifier, f.version,
       f.source_url, NULL, f.path
FROM users u CROSS JOIN firefox_addons f USING (uid);
```

| Column | Meaning |
| --- | --- |
| `username` | The operating system user that owns the browser profile |
| `family`, `browser_type` | `chromium` or `firefox`, and the browser (for example `chrome`, `edge`) |
| `profile` | The browser profile |
| `name`, `identifier`, `version` | Name, extension ID and version |
| `update_url` | Where the extension updates from (Firefox: the source URL) |
| `permissions` | The permissions that the extension asks for (Chromium only) |
| `path` | Folder of the extension on disk |

**In the app:**
- Rows without a path or without an ID are dropped. Rows with the same path are one row (the row that has a user
  name wins).
- One installation for each **browser, user, profile and extension ID**. When old folders of the same extension
  remain on disk, the highest version is current and the others are listed as `stale_folders`.
- The user name goes in its own field, and viewers do not see it.
- The title is the extension ID; the source is the browser. A change of version, permissions or update URL is
  recorded. The Computer page flags an update over plain HTTP and old folders on disk.

### `inv.ide_extensions`

All three platforms use the same SQL:

```sql
SELECT u.username, v.name, v.publisher, v.version, v.path FROM users u CROSS JOIN vscode_extensions v USING (uid);
```

**In the app:** one installation for each user and extension. The title is `publisher.name`, for example
`ms-python.python`, with the source `vscode`. The highest version is kept. A change of version is recorded.

### `inv.packages`

The query reads the packages that developers install with a package manager. The first column, `manager`, names the
manager. The sources are different for each platform.

**Windows:** Chocolatey, npm and pip.

```sql
SELECT 'chocolatey' AS manager, name, version, author AS vendor, path FROM chocolatey_packages
UNION ALL SELECT 'npm', name, version, author, path FROM npm_packages
UNION ALL SELECT 'pip', name, version, author, path FROM python_packages;
```

**macOS:** Homebrew, npm and pip.

```sql
SELECT 'homebrew' AS manager, name, version, NULL AS vendor, path FROM homebrew_packages
UNION ALL SELECT 'npm', name, version, author, path FROM npm_packages
UNION ALL SELECT 'pip', name, version, author, path FROM python_packages;
```

**Linux:** npm and pip. (Linux system packages are in `inv.programs.deb` and `inv.programs.rpm`.)

```sql
SELECT 'npm' AS manager, name, version, author AS vendor, path FROM npm_packages
UNION ALL SELECT 'pip', name, version, author, path FROM python_packages;
```

**In the app:** one installation for each **manager, name and path**, so the same package in two projects is two
installations. The highest version is kept. The title is the package name, with the manager as its source. A change
of version is recorded.

### `inv.runtimes`

Runtimes and database servers: **Java** (with its distribution: Oracle, Eclipse Temurin, Amazon Corretto, Azul Zulu,
Microsoft, BellSoft Liberica, Red Hat or OpenJDK), **PHP**, **Node.js**, **Apache Tomcat**, **Apache HTTP Server**,
**MariaDB**, **MySQL**, **PostgreSQL**, **MongoDB** and **Oracle Database**. The program and package lists miss what
was built from source, unpacked from an archive (a Tomcat or a JDK in `/opt`), installed with nvm or run in a container,
and they cannot tell what is running. This query looks at the computer from several sides and returns one row per piece
of **evidence**, with the same columns on Windows and Linux:

| Column | Meaning |
| --- | --- |
| `evidence` | `process` (running now), `file` (a known binary in a known folder), `installer` (an archive or source folder left on disk, Linux), `service`, `package` (deb, rpm or Windows program), `container` (Linux) or `registry` (Oracle homes, Windows) |
| `name`, `path` | Process, file, service, package or container name, and its path (for a container: the image) |
| `version` | Package version, or the product version of a Windows executable |
| `ports` | TCP and UDP ports the process listens on |
| `detail` | Process: the Tomcat home (`-Dcatalina.home`), the jar a JVM runs (`-jar`), the PHP-FPM configuration file or the PostgreSQL data folder (`-D`). File: its type. Service: its state. Package: deb, rpm or the publisher. Container: its state |

The query never returns a whole command line or environment, because they can hold passwords: `regex_match()` takes
only the values above out of the command line on the computer.

**Windows:**

```sql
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
```

**Linux:**

```sql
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
```

**In the app** (`supabase/functions/_shared/runtimes.ts`):
- The evidence of one computer is grouped into **one installation per product and install home** (for example
  `/opt/tomcat`, `C:\Program Files\PostgreSQL\16`, or one per container). The JDK alias folders of a Linux
  distribution (`/usr/lib/jvm/jre`, `jre-17`, `java-17-openjdk-amd64`) are one installation per major version.
- The **version** comes from the best evidence: the package or the executable, then the container image tag, then
  the folder name (`apache-tomcat-9.0.30`, `.nvm/versions/node/v20.11.0`, `postgresql/14`), then an installer left
  on disk (`/usr/local/src/php-8.1.0.tar.gz`). Where it came from is stored in `attrs.version_source`; an installer
  gives a *likely* version (the program may have been updated since). With two different installers on disk, no version
  is guessed and both are listed in `attrs.other_versions`. Without any version, the screen says "Not confirmed".
- The title is a **program** of the source `runtime`, keyed by product (`tomcat`, `php`) and, for Java, by
  distribution (`java:oracle`, `java:corretto`), so Oracle Java, which needs a licence for commercial use, is a title
  of its own. Classification, policy, CVE and end-of-life checks work as for other programs.
- `attrs` also keeps whether it runs (`running`), its `ports`, `services`, `packages`, the container image, the JDK a
  Tomcat runs on (`java_home`), the jar files a JVM runs (`apps`) and the Oracle instances (`instances`).
- A change of version, install home or running state is recorded in the history.
- macOS has no runtimes query yet.

## Support queries

These queries do not collect inventory. They make the inventory queries safe and efficient.

### `inv.capability_probe`

```sql
SELECT name FROM osquery_registry WHERE registry = 'table'
```

It returns the **names of all the osquery tables** that the agent of a computer has. The *capability probe* runs it
**once for each tenant and platform**, on the most recently seen computer that is online (Settings › Queries ›
**Probe again**). The result tells which inventory queries a tenant can run. A query whose tables are missing is
**skipped** with the message "Skipped: missing osquery tables ...", and it does not use a run.

### Online check (not an osquery query)

Before it sends a run, the collector asks Sophos Central which computers are online. It uses this GraphQL query,
in batches of 100 computers:

```graphql
query Online($input: EndpointSessionsFilter!) {
  liveDiscoverEndpointSearch(input: $input) { items { id online } pages { nextKey } }
}
```

The `online` field of this query is reliable. The `online` field of the Endpoint API is disabled in production.
Computers that are offline are checked again later the same day, and no run is spent on them.

### Computer list (not an osquery query)

The list of computers (name, operating system, health, last seen) comes from the **Endpoint API**
(`GET /endpoint/v1/endpoints`), not from a query. The sync runs when a tenant was not synced for 20 hours, and before its cycle opens.

## Versions

A query has a **version** (`query_catalog.version`). Rules:

- A query **never changes after it is released**. A new shape, or a new meaning of the result, gets a new
  version.
- A cycle uses the **latest version** of each query. Settings › Queries shows only that version.
- When a computer returns its **first result of a new version**, the app makes a new **baseline** and records **no
  change events**. So a new version never creates false changes.

| Query | Version | What changed |
| --- | --- | --- |
| All 19 | 1 | First release (Phase 3) |
| `inv.runtimes` | 1 | First release (Dec 2026): Windows and Linux |
| `inv.programs`, `inv.programs.deb`, `inv.programs.rpm` | 2 | **The SQL is the same as version 1.** The version tells the normalizer to remove the version number and the architecture from the program name, so one product is one title. Version 1 results keep their old keys, so their stored hashes never change |

## Data Lake (softwareinfo)

This is not an osquery query. It is an optional gap fill for Windows computers that Live Endpoint Search has never collected (for example, computers that are offline most of the time). It is off by default; admins turn it on per tenant in Scans › Schedule.

The Sophos Data Lake is read through the Sophos Fusion Search GraphQL API (`https://api.taegis.sophos.com/graphql`). It uses the same OAuth token as Sophos Central and the header `X-Tenant-ID`. The collector searches 20 computers at a time, with a window of 26 hours that ends at the last whole UTC hour that is at least 15 minutes ago (so that a search does not catch a snapshot that Sophos is still writing). A search returns at most 10,000 rows. When a search has 10,000 rows or more, the collector searches each half of the computers again, down to one computer. One computer that still has too many rows, or that has an endpoint id that is not a UUID, is marked as checked with no data and is tried again at its next turn.

```
from softwareinfo where normalizer = 'sophos-xdr-it-hygiene-ingestor' and host_id in ('<endpoint id>', ...) earliest='<start>' latest='<end>' | fields host_id, time, product.name, product.version, product.vendor_name, product.uid, product.type_id, product.path, product.source, product.url_string, original_data
```

Sophos writes one full snapshot per computer per day. The app keeps only the rows within 10 minutes of the newest row of each computer. When a computer has a snapshot, a domain with no rows (for example, Chrome was removed) is stored as an empty snapshot, which closes the old rows of that domain. A computer with no rows at all gets no snapshot.

| Domain | Rows with `product.type_id` | Column | Source |
| --- | --- | --- | --- |
| Programs | `TYPE_ID_APPLICATION` | `name` | `product.name`, else `original_data.name` (a row without a name is dropped) |
| | | `version` | `product.version` |
| | | `publisher` | `product.vendor_name` |
| | | `install_location` | empty (not in the Data Lake) |
| | | `install_date` | `original_data.installDate` |
| | | `identifying_number` | `product.uid` |
| Extensions | `TYPE_ID_BROWSER_EXTENSION` | `identifier` | `product.uid` |
| | | `name` | `product.name` |
| | | `version` | `product.version` |
| | | `path` | `product.path` |
| | | `username` | `original_data.username` |
| | | `browser_type` | `product.source`, in lower case |
| | | `update_url` | `product.url_string` |

**Source rule:** a computer is a target only when it is a Windows computer and has no applied Live Endpoint Search snapshot of that domain. At its first Live Endpoint Search collection, Live Endpoint Search takes over without change events. The Data Lake has no Firefox extensions, no Store (AppX) apps, no macOS or Linux data and no install locations. The console shows "Data Lake snapshot <date>" in the header of a computer while it has open Data Lake rows.

## Data Lake (patchstate)

Windows patches (hotfixes) come from the Data Lake too. There is no Live Endpoint Search source for them, so the source rule above does not apply: with the switch **Collect Windows patch state from the Sophos Data Lake** on (Scans › Schedule), every live Windows computer is a target, also the ones Live Endpoint Search collects. The search takes 10 computers at a time (a computer reports many patches) and uses the same 26-hour window, the same split on the 10,000-row limit and the same "no rows, no snapshot" rule as `softwareinfo`.

```
from patchstate where normalizer = 'sophos-xdr-it-hygiene-ingestor' and host_id in ('<endpoint id>', ...) earliest='<start>' latest='<end>' | fields host_id, time, kb_article.title, kb_article.install_time, kb_article.uid, original_data
```

| Column | Source |
| --- | --- |
| `uid` (the item key) | `kb_article.uid`, else the KB number, else the title (a row with none of them is dropped) |
| `kb` | the first `KB` followed by digits in `kb_article.title` (upper case), else empty |
| `title` | `kb_article.title` |
| `installed_at` | `kb_article.install_time` (epoch milliseconds are written as an ISO time) |
| `installed_by` | `original_data.InstalledBy` |

Patches are kept over time like disks: one open row per uid; a later snapshot without a patch closes it. A change of the KB, title or install time makes a new version; the installer does not. The query row `dl.patches` in the catalog is a reference only and is never scheduled. The console shows the last patch of a computer (the newest `installed_at` that is an ISO date) and calls it stale when it is older than **Patch considered stale after (days)** (default 60). A computer with no patch data is "unknown", never stale.

## What is collected and what is not

**Collected:** names, versions, publishers and install locations of software; extension IDs, update URLs and
permissions; the names of the operating system users that own browser profiles and editor extensions; hardware
model, **serial number**, hardware UUID, CPU, memory, BIOS and disk sizes.

**Collected by `inv.runtimes` only:** the name, path and listening ports of the processes of the runtimes and database
servers above, the names of files in their install folders, and the few values of their command lines listed in
[`inv.runtimes`](#invruntimes) (never the whole command line or the environment).

**Not collected:** file contents, documents, browsing history, passwords, cookies, other running processes, network
connections, logged-in sessions, event logs or any user data outside the tables above. The queries only **read**.

**Access in the console:** the user names are hidden from the viewer role.

**What goes to the Dictionary Hub** (only when sharing is on): the metadata of titles that the Hub does not know
yet (kind, source, match key, name, vendor, description) and the operating system families where each title is
installed. **Never** the host names, user names, serial numbers, installed versions or counts. See the
[README](../README.md#connect-to-a-dictionary-hub).

## Run a query by hand

You can paste any of the SQL blocks above in **Sophos Central › Threat Analysis Center › Live Discover** (choose a
computer that is online, and paste the SQL in a new query) to see the result before the app collects it. This is
the best way to test a query for a demo of Live Endpoint Query. The column names of the result are the ones in the
tables of this document.

Some columns depend on the version of osquery in the Sophos agent. If a column is missing on an old agent, the
query fails on that computer, and the task shows the error in Scans.

## Add or change a query

Queries change only by migration (`supabase/migrations`). The steps, and the tests that protect them, are in
[docs/operations.md › Add a query version](operations.md#add-a-query-version). The test `src/test/queries-doc.test.ts`
checks that every SQL in this document is the same as the SQL in the catalog, so change both together.

Back to the [README](../README.md).
