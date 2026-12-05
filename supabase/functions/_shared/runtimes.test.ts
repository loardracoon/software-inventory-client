import { describe, expect, it } from "vitest";
import fixture from "../../../fixtures/runtimes_linux-lab.json";
import { hashItems, normalize } from "./normalize";
import { detectRuntimes, upstreamVersion, type RuntimeRow } from "./runtimes";

const pick = (rows: RuntimeRow[], platform: string) =>
  detectRuntimes(rows, platform).map((r) => ({ name: r.name, version: r.version, source: r.versionSource, home: r.home, running: r.running, ports: r.ports }));

const row = (evidence: string, name: string, path: string | null = null, extra: Partial<Record<string, unknown>> = {}): RuntimeRow => ({
  evidence,
  name,
  path,
  version: null,
  ports: null,
  detail: null,
  ...extra,
});

describe("upstreamVersion", () => {
  it("drops the epoch and the packaging revision", () => {
    expect(upstreamVersion("1:10.6.18-0ubuntu0.22.04.1")).toBe("10.6.18");
    expect(upstreamVersion("17.0.21.1+2-1~22.04.1")).toBe("17.0.21.1");
    expect(upstreamVersion("15.8-1.amzn2023.0.1")).toBe("15.8");
    expect(upstreamVersion("12.22.9~dfsg-1ubuntu3")).toBe("12.22.9");
    expect(upstreamVersion("")).toBeNull();
  });
});

describe("detectRuntimes on the lab servers (live rows, Dec 5, 2026)", () => {
  it("Ubuntu 22.04: Apache, OpenJDK 17, PHP and Tomcat built by hand, versions from the installers left on disk", () => {
    expect(pick(fixture.ubuntu, "linux")).toEqual([
      { name: "Apache HTTP Server", version: "2.4.52", source: "package", home: "/usr", running: true, ports: [80] },
      { name: "OpenJDK", version: "17.0.21.1", source: "package", home: "/usr/lib/jvm/java-17-openjdk-amd64", running: true, ports: [] },
      { name: "PHP", version: "8.1.0", source: "installer", home: "/usr/local", running: true, ports: [9000] },
      { name: "Apache Tomcat", version: "9.0.30", source: "installer", home: "/opt/tomcat", running: true, ports: [8080] },
    ]);
  });

  it("Amazon Linux 2023: the jre and jre-openjdk alias folders are the Corretto package, not another JDK", () => {
    const found = detectRuntimes(fixture.amzn, "linux");
    expect(found.map((r) => [r.name, r.version])).toEqual([
      ["Apache HTTP Server", "2.4.71"],
      ["Amazon Corretto", "17.0.21.1.2"],
      ["PHP", "8.1.0"],
      ["Apache Tomcat", "9.0.30"],
    ]);
    const tomcat = found.find((r) => r.product === "tomcat")!;
    expect(tomcat.javaHome).toBe("/usr/lib/jvm/java-17-amazon-corretto.x86_64");
    expect(found.find((r) => r.product === "java")?.home).toBe("/usr/lib/jvm/java-17-amazon-corretto");
    expect(tomcat.services).toEqual(["tomcat-lab.service"]);
    expect(tomcat.evidence).toEqual(["file", "installer", "process", "service"]);
  });
});

describe("detectRuntimes rules", () => {
  it("keeps PHP versions of the distribution apart and ignores the meta packages", () => {
    const rows = [
      row("package", "php8.1-cli", null, { version: "8.1.2-1ubuntu2.20" }),
      row("package", "php8.1-common", null, { version: "8.1.2-1ubuntu2.20" }),
      row("package", "php8.2-fpm", null, { version: "8.2.26-1+ubuntu22.04.1+deb.sury.org+1" }),
      row("package", "php-common", null, { version: "2:92ubuntu1" }),
      row("file", "php8.1", "/usr/bin/php8.1"),
      row("file", "php", "/usr/bin/php"),
      row("process", "php-fpm8.2", "/usr/sbin/php-fpm8.2", { ports: "9000", detail: "/etc/php/8.2/fpm/php-fpm.conf" }),
    ];
    expect(pick(rows, "linux")).toEqual([
      { name: "PHP", version: "8.1.2", source: "package", home: "/usr", running: false, ports: [] },
      { name: "PHP", version: "8.2.26", source: "package", home: "/usr", running: true, ports: [9000] },
    ]);
  });

  it("joins a PostgreSQL package, its binary and its running server", () => {
    const rows = [
      row("package", "postgresql-14", null, { version: "14.13-0ubuntu0.22.04.1" }),
      row("file", "postgres", "/usr/lib/postgresql/14/bin/postgres"),
      row("process", "postgres", "/usr/lib/postgresql/14/bin/postgres", { ports: "5432", detail: "/var/lib/postgresql/14/main" }),
      row("service", "postgresql@14-main.service", "/lib/systemd/system/postgresql@.service", { detail: "active" }),
    ];
    const [pg] = detectRuntimes(rows, "linux");
    expect(pg).toMatchObject({ name: "PostgreSQL", version: "14.13", home: "/usr/lib/postgresql/14", running: true, ports: [5432] });
    expect(pg.services).toEqual(["postgresql@14-main.service"]);
  });

  it("reads Windows versions from the executables, programs and registry", () => {
    const rows = [
      row("process", "java.exe", "C:\\Program Files\\Eclipse Adoptium\\jdk-17.0.9.9-hotspot\\bin\\java.exe", { version: "17.0.9.0", detail: "C:\\apps\\billing.jar" }),
      row("package", "Eclipse Temurin JDK with Hotspot 17.0.9+9 (x64)", "C:\\Program Files\\Eclipse Adoptium\\jdk-17.0.9.9-hotspot\\", { version: "17.0.9.9" }),
      row("file", "java.exe", "C:\\Program Files\\Java\\jre1.8.0_401\\bin\\java.exe", { version: "8.0.4010.10" }),
      row("package", "Java 8 Update 401 (64-bit)", null, { version: "8.0.4010.10" }),
      row("file", "postgres.exe", "C:\\Program Files\\PostgreSQL\\16\\bin\\postgres.exe", { version: "16.2.0.0" }),
      row("service", "postgresql-x64-16", "C:\\Program Files\\PostgreSQL\\16\\bin\\pg_ctl.exe runservice", { detail: "RUNNING" }),
      row("registry", "ORACLE_HOME", "C:\\app\\oracle\\product\\19.0.0\\dbhome_1"),
      row("registry", "ORACLE_SID", "ORCL"),
      row("file", "oracle.exe", "C:\\app\\oracle\\product\\19.0.0\\dbhome_1\\bin\\oracle.exe", { version: "19.0.0.0.0" }),
    ];
    const found = detectRuntimes(rows, "windows");
    expect(found.map((r) => [r.name, r.version, r.versionSource, r.running])).toEqual([
      ["Oracle Java", "1.8.0_401", "package", false],
      ["Eclipse Temurin", "17.0.9.9", "package", true],
      ["Oracle Database", "19.0.0", "executable", false],
      ["PostgreSQL", "16.2.0", "executable", true],
    ]);
    expect(found.find((r) => r.distribution === "temurin")?.apps).toEqual(["billing.jar"]);
    expect(found.find((r) => r.product === "oracle-database")?.instances).toEqual(["ORCL"]);
  });

  it("reports containers with the version of their image tag", () => {
    const rows = [row("container", "/shop-db", "postgres:16.2-alpine", { detail: "running" }), row("container", "web", "php:8.2-apache", { detail: "exited" })];
    expect(detectRuntimes(rows, "linux").map((r) => [r.name, r.version, r.versionSource, r.running, r.scopeKey, r.containerImage])).toEqual([
      ["PHP", "8.2", "container", false, "container:web", "php:8.2-apache"],
      ["PostgreSQL", "16.2", "container", true, "container:shop-db", "postgres:16.2-alpine"],
    ]);
  });

  it("does not guess between two installers and keeps a running service that has no files", () => {
    const rows = [
      row("file", "catalina.jar", "/opt/tomcat/lib/catalina.jar"),
      row("installer", "apache-tomcat-9.0.30.tar.gz", "/tmp/apache-tomcat-9.0.30.tar.gz"),
      row("installer", "apache-tomcat-10.1.5.tar.gz", "/root/apache-tomcat-10.1.5.tar.gz"),
      row("service", "mongod.service", "/lib/systemd/system/mongod.service", { detail: "active" }),
      row("service", "mariadb.service", "/lib/systemd/system/mariadb.service", { detail: "inactive" }),
    ];
    const found = detectRuntimes(rows, "linux");
    expect(found.map((r) => [r.name, r.version, r.running, r.otherVersions])).toEqual([
      ["MongoDB Server", null, true, []],
      ["Apache Tomcat", null, false, ["9.0.30", "10.1.5"]],
    ]);
  });

  it("keeps the JDK home stable whether Tomcat runs or not", () => {
    const withoutProcesses = fixture.ubuntu.filter((r) => r.evidence !== "process");
    const home = (rows: RuntimeRow[]) => detectRuntimes(rows, "linux").find((r) => r.product === "java")?.home;
    expect(home(fixture.ubuntu)).toBe("/usr/lib/jvm/java-17-openjdk-amd64");
    expect(home(withoutProcesses)).toBe("/usr/lib/jvm/java-17-openjdk-amd64");
    expect(home([...fixture.ubuntu].reverse())).toBe("/usr/lib/jvm/java-17-openjdk-amd64");
  });

  it("finds Node.js of nvm users by folder", () => {
    const rows = [row("file", "node", "/home/dev/.nvm/versions/node/v20.11.0/bin/node"), row("package", "nodejs", null, { version: "12.22.9~dfsg-1ubuntu3" })];
    expect(pick(rows, "linux")).toEqual([
      { name: "Node.js", version: "20.11.0", source: "folder", home: "/home/dev/.nvm/versions/node/v20.11.0", running: false, ports: [] },
      { name: "Node.js", version: "12.22.9", source: "package", home: "/usr", running: false, ports: [] },
    ]);
  });
});

describe("normalize runtimes", () => {
  it("makes programs of the source runtime, with stable hashes", async () => {
    const normalized = normalize("runtimes", "linux", "inv.runtimes", fixture.ubuntu, 1);
    expect(normalized.kind).toBe("software");
    const tomcat = normalized.items.find((i) => "title" in i && i.title.match_key === "tomcat");
    expect(tomcat).toMatchObject({
      title: { kind: "program", source: "runtime", match_key: "tomcat", canonical_name: "Apache Tomcat", vendor: "Apache Software Foundation" },
      scope_key: "/opt/tomcat",
      version: "9.0.30",
      path: "/opt/tomcat",
      attrs: { product: "tomcat", version_source: "installer", running: true, ports: [8080], java_home: "/usr/lib/jvm/java-17-openjdk-amd64" },
    });
    const first = await hashItems(normalized);
    const again = await hashItems(normalize("runtimes", "linux", "inv.runtimes", [...fixture.ubuntu].reverse(), 1));
    expect(again.content_hash).toBe(first.content_hash);
  });
});
