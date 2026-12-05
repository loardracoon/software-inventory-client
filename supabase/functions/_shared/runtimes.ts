// Runtimes and database servers (query inv.runtimes): Java, PHP, Node.js, Apache Tomcat, Apache HTTP Server,
// MariaDB, MySQL, PostgreSQL, MongoDB and Oracle Database.
//
// The query returns evidence rows (evidence, name, path, version, ports, detail): running processes, files in
// known install folders, installers left on disk, services, packages, containers and (Windows) registry keys.
// This module groups the evidence of one computer into installations: one per product and install home.
// The version comes from the best evidence (package or executable version > container tag > folder name >
// installer file left on disk). Pure and runtime-neutral, like normalize.ts.

export type RuntimeRow = Record<string, unknown>;

export type ProductId =
  | "java"
  | "php"
  | "nodejs"
  | "tomcat"
  | "httpd"
  | "mariadb"
  | "mysql"
  | "postgresql"
  | "mongodb"
  | "oracle-database";

type JavaDistribution = "oracle" | "temurin" | "corretto" | "zulu" | "microsoft" | "liberica" | "redhat" | "openjdk" | "unknown";

export type VersionSource = "package" | "executable" | "container" | "folder" | "installer";

const VERSION_RANK: Record<VersionSource, number> = { package: 1, executable: 1, container: 2, folder: 3, installer: 4 };

type Evidence = "process" | "file" | "installer" | "service" | "package" | "container" | "registry";

const PRODUCTS: Record<ProductId, { name: string; vendor: string }> = {
  java: { name: "Java", vendor: "" },
  php: { name: "PHP", vendor: "The PHP Group" },
  nodejs: { name: "Node.js", vendor: "OpenJS Foundation" },
  tomcat: { name: "Apache Tomcat", vendor: "Apache Software Foundation" },
  httpd: { name: "Apache HTTP Server", vendor: "Apache Software Foundation" },
  mariadb: { name: "MariaDB Server", vendor: "MariaDB Foundation" },
  mysql: { name: "MySQL Server", vendor: "Oracle" },
  postgresql: { name: "PostgreSQL", vendor: "PostgreSQL Global Development Group" },
  mongodb: { name: "MongoDB Server", vendor: "MongoDB" },
  "oracle-database": { name: "Oracle Database", vendor: "Oracle" },
};

const JAVA: Record<JavaDistribution, { name: string; vendor: string | null }> = {
  oracle: { name: "Oracle Java", vendor: "Oracle" },
  temurin: { name: "Eclipse Temurin", vendor: "Eclipse Adoptium" },
  corretto: { name: "Amazon Corretto", vendor: "Amazon" },
  zulu: { name: "Azul Zulu", vendor: "Azul" },
  microsoft: { name: "Microsoft Build of OpenJDK", vendor: "Microsoft" },
  liberica: { name: "BellSoft Liberica", vendor: "BellSoft" },
  redhat: { name: "Red Hat build of OpenJDK", vendor: "Red Hat" },
  openjdk: { name: "OpenJDK", vendor: "OpenJDK" },
  unknown: { name: "Java", vendor: null },
};

export type RuntimeInstall = {
  product: ProductId;
  distribution: JavaDistribution | null;
  matchKey: string;
  name: string;
  vendor: string | null;
  scopeKey: string;
  home: string | null;
  version: string | null;
  versionSource: VersionSource | null;
  running: boolean;
  ports: number[];
  evidence: Evidence[];
  packages: string[];
  services: string[];
  containerImage: string | null;
  javaHome: string | null;
  apps: string[];
  instances: string[];
  otherVersions: string[];
};

type Group = {
  product: ProductId;
  distribution: JavaDistribution | null;
  distributionWeak: boolean;
  key: string;
  home: string | null;
  homes: Set<string>; // every home seen (the JDK alias folders of one major version)
  version: { value: string; source: VersionSource } | null;
  minor: string | null; // major or major.minor hint used to merge evidence (PHP 8.1, PostgreSQL 14, Java 17)
  running: boolean;
  ports: Set<number>;
  evidence: Set<Evidence>;
  packages: Set<string>;
  services: Set<string>;
  containerImage: string | null;
  javaHome: string | null;
  apps: Set<string>;
  instances: Set<string>;
  otherVersions: Set<string>;
};

function text(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  return s === "" ? null : s;
}

function windowsPath(path: string): boolean {
  return /^[a-z]:[\\/]/i.test(path) || path.includes("\\");
}

function segments(path: string): string[] {
  return path.split(/[\\/]+/).filter(Boolean);
}

// Parent folder ("/usr/lib/jvm/x/bin/java", 2 → "/usr/lib/jvm/x"), keeping the separator style.
function parent(path: string, levels = 1): string {
  const sep = windowsPath(path) ? "\\" : "/";
  const parts = path.split(/[\\/]+/);
  const kept = parts.slice(0, Math.max(1, parts.length - levels)).join(sep);
  return kept === "" ? sep : kept;
}

function homeKey(home: string): string {
  return home.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

// "1:10.6.18-0ubuntu0.22.04.1" → "10.6.18"; "17.0.21.1+2-1~22.04.1" → "17.0.21.1"; rpm "15.8-1.amzn2023" → "15.8".
export function upstreamVersion(version: string | null): string | null {
  const v = text(version)?.replace(/^\d+:/, "");
  if (!v) return null;
  const head = v.split(/[-+~]/)[0];
  return /\d/.test(head) ? head : null;
}

// Windows file versions carry trailing zeros: "16.2.0.0" → "16.2.0", "19.0.0.0.0" → "19.0.0".
function trimFileVersion(version: string | null): string | null {
  const v = text(version);
  if (!v || !/\d/.test(v)) return null;
  const parts = v.split(".");
  while (parts.length > 3 && parts.at(-1) === "0") parts.pop();
  return parts.join(".");
}

function majorMinor(version: string | null, parts = 2): string | null {
  const m = (version ?? "").match(/\d+/g);
  return m ? m.slice(0, parts).join(".") : null;
}

function versionNumbers(version: string): number[] {
  return version.match(/\d+/g)?.map(Number) ?? [];
}

function compare(a: string, b: string): number {
  const x = versionNumbers(a);
  const y = versionNumbers(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? -1) - (y[i] ?? -1);
    if (d !== 0) return d;
  }
  return 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Java

function javaDistribution(text: string): { distribution: JavaDistribution; weak: boolean } {
  const s = text.toLowerCase();
  if (s.includes("corretto")) return { distribution: "corretto", weak: false };
  if (s.includes("temurin") || s.includes("adoptium") || s.includes("adoptopenjdk")) return { distribution: "temurin", weak: false };
  if (s.includes("zulu") || s.includes("azul")) return { distribution: "zulu", weak: false };
  if (s.includes("liberica") || s.includes("bellsoft")) return { distribution: "liberica", weak: false };
  if (s.includes("microsoft")) return { distribution: "microsoft", weak: false };
  if (/red ?hat/.test(s)) return { distribution: "redhat", weak: false };
  if (s.includes("oracle") || /[\\/]usr[\\/]java[\\/]/.test(s) || /program files( \(x86\))?[\\/]java[\\/]/.test(s) || /^java \d+ update/.test(s) || /^java\(tm\)/.test(s)) {
    return { distribution: "oracle", weak: false };
  }
  // jre-openjdk, jre-17-openjdk and default-java are aliases (alternatives) that any distribution may provide.
  if (/openjdk/.test(s)) return { distribution: "openjdk", weak: /(^|[\\/])jre(-\d+)?-openjdk$/.test(s.replace(/[\\/]+$/, "")) };
  return { distribution: "unknown", weak: true };
}

// Major version from a JDK folder or package name: java-17-openjdk-amd64, java-1.17.0-openjdk, jdk-21.0.2, jre1.8.0_401.
function javaMajor(name: string): string | null {
  const m = name.toLowerCase().match(/(?:java|jdk|jre|corretto|zulu|temurin)[-_]?(?:1\.)?(\d{1,2})(?!\d)/);
  return m ? m[1] : null;
}

// Full version in a folder name: jdk-21.0.2 → 21.0.2, jre1.8.0_401 → 1.8.0_401, jdk-17.0.9.9-hotspot → 17.0.9.9.
function javaFolderVersion(name: string): string | null {
  const m = name.toLowerCase().match(/^(?:jdk|jre|openjdk|zulu|amazon-corretto)[-_]?(\d+(?:[._]\d+)+)/);
  return m ? m[1] : null;
}

function javaPackage(name: string, version: string | null): { distribution: JavaDistribution; major: string | null; version: string | null } | null {
  const n = name.toLowerCase();
  if (!/(openjdk|corretto|temurin|zulu|jdk|jre|java)/.test(n) || /^(java-common|ca-certificates-java|javapackages|tzdata-java)/.test(n)) return null;
  let distribution = javaDistribution(n).distribution;
  if (distribution === "unknown" && /^(jdk|jre)-?\d/.test(n)) distribution = "oracle"; // Oracle's rpm is named jdk-17
  return { distribution, major: javaMajor(n) ?? majorMinor(upstreamVersion(version), 1), version: upstreamVersion(version) };
}

// ---------------------------------------------------------------------------------------------------------------
// Product of a row

type Hint = {
  product: ProductId;
  home: string | null;
  minor?: string | null;
  version?: { value: string; source: VersionSource } | null;
  distribution?: JavaDistribution | null;
  distributionWeak?: boolean;
};

const LINUX_PREFIX = /^(.*?)\/(?:s?bin|libexec)\/[^/]+$/;

function linuxPrefix(path: string): string {
  return path.match(LINUX_PREFIX)?.[1] || "/";
}

// php8.1, php-fpm8.1, /etc/php/8.1/fpm/php-fpm.conf, /opt/remi/php81 → 8.1
function phpMinor(value: string): string | null {
  const m = value.match(/php-?(?:fpm|cgi)?-?(\d)\.?(\d)(?!\d)/i) ?? value.match(/\/etc\/php\/(\d)\.(\d+)\//);
  return m ? `${m[1]}.${m[2]}` : null;
}

function hintFromBinary(name: string, path: string | null, version: string | null): Hint | null {
  const n = name.toLowerCase().replace(/\.exe$/, "");
  const p = path ?? "";
  const win = windowsPath(p);
  const fileVersion = win ? trimFileVersion(version) : null;
  const executable = fileVersion ? { value: fileVersion, source: "executable" as const } : null;

  if (n === "java" || n === "javaw") {
    if (!p) return null;
    let home = parent(p, 2);
    if (/[\\/]jre$/i.test(home) && /[\\/](jdk|java)[^\\/]*[\\/]jre$/i.test(home)) home = parent(home);
    const folder = segments(home).at(-1) ?? "";
    const folderVersion = javaFolderVersion(folder);
    const { distribution, weak } = javaDistribution(home);
    return {
      product: "java",
      home,
      minor: javaMajor(folder) ?? majorMinor(fileVersion, 1),
      distribution,
      distributionWeak: weak,
      // Oracle's java.exe says 8.0.4010.10 for 1.8.0_401: the folder name is the version people know.
      version: folderVersion ? { value: folderVersion, source: "folder" } : executable,
    };
  }
  if (n === "catalina.jar" || /^tomcat\d*w?$/.test(n)) {
    if (!p) return null;
    const home = parent(p, 2);
    const folderVersion = (segments(home).at(-1) ?? "").match(/tomcat[- ]?(\d+(?:\.\d+)+)/i)?.[1] ?? null;
    return { product: "tomcat", home, version: folderVersion ? { value: folderVersion, source: "folder" } : null };
  }
  if (/^php(-fpm|-cgi)?[\d.]*$/.test(n)) {
    if (win) return { product: "php", home: p ? parent(p) : null, minor: majorMinor(fileVersion), version: executable };
    if (!p) return { product: "php", home: null, minor: phpMinor(n) };
    return { product: "php", home: linuxPrefix(p), minor: phpMinor(n) ?? phpMinor(p) };
  }
  if (n === "node" || n === "nodejs") {
    if (!p) return null;
    if (win) return { product: "nodejs", home: parent(p), version: executable };
    const nvm = p.match(/^(.*\/\.nvm\/versions\/node\/v(\d+(?:\.\d+)+))\/bin\/node$/);
    if (nvm) return { product: "nodejs", home: nvm[1], version: { value: nvm[2], source: "folder" } };
    return { product: "nodejs", home: linuxPrefix(p) };
  }
  if (n === "apache2" || n === "httpd") {
    return { product: "httpd", home: p ? (win ? parent(p, 2) : linuxPrefix(p)) : null, version: executable };
  }
  if (n === "mariadbd" || n === "mysqld") {
    const product: ProductId = n === "mariadbd" || /mariadb/i.test(p) ? "mariadb" : "mysql";
    const home = p ? (win ? parent(p, 2) : linuxPrefix(p)) : null;
    const folderVersion = (home && segments(home).at(-1)?.match(/(?:mariadb|mysql server)[- ]?(\d+(?:\.\d+)+)/i)?.[1]) ?? null;
    return { product, home, version: executable ?? (folderVersion ? { value: folderVersion, source: "folder" } : null) };
  }
  if (n === "postgres" || n === "postmaster" || n === "pg_ctl") {
    if (!p) return null;
    const home = parent(p, 2);
    const major = p.match(/(?:postgresql[\\/]|pgsql-)(\d+(?:\.\d+)?)[\\/]/i)?.[1] ?? null;
    if (!win && /^\/usr\/s?bin$/.test(parent(p))) return { product: "postgresql", home: "/usr", version: null };
    return {
      product: "postgresql",
      home,
      minor: major,
      version: executable ?? (major ? { value: major, source: "folder" } : null),
    };
  }
  if (n === "mongod") {
    if (!p) return null;
    const home = win ? parent(p, 2) : linuxPrefix(p);
    const folderVersion = win ? (segments(home).at(-1)?.match(/^(\d+(?:\.\d+)+)$/)?.[1] ?? null) : null;
    return { product: "mongodb", home, version: executable ?? (folderVersion ? { value: folderVersion, source: "folder" } : null) };
  }
  if (n === "oracle" || n.startsWith("ora_pmon_") || n === "tnslsnr") {
    if (!p) return n.startsWith("ora_pmon_") ? { product: "oracle-database", home: null } : null;
    const home = parent(p, 2);
    const release = p.match(/product[\\/](\d+(?:\.\d+)+)[\\/]/i)?.[1] ?? null;
    return {
      product: "oracle-database",
      home,
      version: executable ?? (release ? { value: release, source: "folder" } : null),
    };
  }
  return null;
}

// Linux package names (deb and rpm) and Windows program names.
function hintFromPackage(name: string, version: string | null, location: string | null, windows: boolean): Hint | null {
  const n = name.toLowerCase();
  const v = windows ? trimFileVersion(version) : upstreamVersion(version);
  const pkg = v ? { value: v, source: "package" as const } : null;
  const home = windows && location ? location.replace(/[\\/]+$/, "") : null;

  const java = /(java|jdk|jre|corretto|temurin|zulu)/.test(n) && !/(javascript|java auto updater|java update|ca-certificates)/.test(n);
  if (java) {
    if (windows) {
      const { distribution, weak } = javaDistribution(`${n} ${location ?? ""}`);
      const folderMajor = home ? javaMajor(segments(home).at(-1) ?? "") : null;
      const update = n.match(/java (\d+) update (\d+)/);
      const major = update?.[1] ?? folderMajor ?? javaMajor(n) ?? majorMinor(v, 1);
      const version = update ? { value: `1.${update[1]}.0_${update[2]}`, source: "package" as const } : pkg;
      return { product: "java", home, minor: major, distribution, distributionWeak: weak, version };
    }
    const j = javaPackage(n, version);
    if (!j) return null;
    return { product: "java", home: null, minor: j.major, distribution: j.distribution, distributionWeak: false, version: j.version ? { value: j.version, source: "package" } : null };
  }
  if (/^(php|libapache2-mod-php)/.test(n) || (windows && /\bphp\b/.test(n))) {
    const minor = phpMinor(n);
    // Debian meta packages (php, php-common, php-cli) carry the packaging version, not PHP's.
    if (!windows && !minor && /^\d+:/.test(version ?? "") && !/^\d+:\d+\.\d+/.test(version ?? "")) return null;
    return { product: "php", home: windows ? home : "/usr", minor: minor ?? majorMinor(v), version: pkg };
  }
  if (/^nodejs\d*$/.test(n) || (windows && /^node\.js/.test(n))) return { product: "nodejs", home: windows ? home : "/usr", version: pkg };
  if (/tomcat/.test(n)) {
    const tomcatHome = windows ? home : `/usr/share/${n.replace(/-.*$/, "")}`;
    return { product: "tomcat", home: tomcatHome, version: pkg };
  }
  if (/^(apache2|httpd)$/.test(n) || (windows && /apache http server/.test(n))) return { product: "httpd", home: windows ? home : "/usr", version: pkg };
  if (/mariadb/.test(n)) return { product: "mariadb", home: windows ? home : "/usr", version: pkg };
  if (/^mysql\d*-server|mysql server/.test(n)) return { product: "mysql", home: windows ? home : "/usr", version: pkg };
  if (/postgresql/.test(n)) {
    const deb = n.match(/^postgresql-(\d+)$/);
    const major = deb?.[1] ?? n.match(/^postgresql(\d+)-server$/)?.[1] ?? majorMinor(v, 1);
    const linuxHome = deb ? `/usr/lib/postgresql/${deb[1]}` : "/usr";
    return { product: "postgresql", home: windows ? home : linuxHome, minor: major, version: pkg };
  }
  if (/mongodb/.test(n)) return { product: "mongodb", home: windows ? home : "/usr", version: pkg };
  if (/oracle database/.test(n)) return { product: "oracle-database", home, version: pkg };
  return null;
}

const INSTALLER = /^(php|apache-tomcat|node|jdk|openjdk|mariadb|postgresql|mongodb-linux-[a-z0-9_]+)-v?(\d+(?:\.\d+)+)/i;

function installerHint(filename: string): { product: ProductId; version: string } | null {
  const m = filename.match(INSTALLER);
  if (!m) return null;
  const map: Record<string, ProductId> = {
    php: "php",
    "apache-tomcat": "tomcat",
    node: "nodejs",
    jdk: "java",
    openjdk: "java",
    mariadb: "mariadb",
    postgresql: "postgresql",
  };
  const key = m[1].toLowerCase();
  const product = map[key] ?? (key.startsWith("mongodb-linux") ? "mongodb" : null);
  if (!product) return null;
  // mongodb-linux-x86_64-ubuntu2204-7.0.5 has the release last.
  const version = product === "mongodb" ? (filename.match(/-(\d+\.\d+\.\d+)(?=\.t|$)/)?.[1] ?? m[2]) : m[2];
  return { product, version };
}

function serviceProduct(name: string): ProductId | null {
  const n = name.toLowerCase();
  if (/^tomcat/.test(n)) return "tomcat";
  if (/php/.test(n)) return "php";
  if (/^postgres/.test(n)) return "postgresql";
  if (/^mariadb/.test(n)) return "mariadb";
  if (/^mysql/.test(n)) return "mysql";
  if (/^mongo/.test(n)) return "mongodb";
  if (/^oracle/.test(n)) return "oracle-database";
  if (/^(httpd|apache)/.test(n)) return "httpd";
  if (/^pm2/.test(n)) return "nodejs";
  return null;
}

// Docker image → product and tag: "php:8.2-apache", "library/postgres:16.2", "bitnami/tomcat:9.0".
function imageProduct(image: string): { product: ProductId; distribution: JavaDistribution | null; version: string | null } | null {
  const [repo, tag = ""] = image.toLowerCase().split("@")[0].split(/:(?=[^/]*$)/);
  const last = repo.split("/").at(-1) ?? "";
  const version = tag.match(/^v?(\d+(?:\.\d+)*)/)?.[1] ?? null;
  const map: Record<string, ProductId> = {
    php: "php",
    node: "nodejs",
    tomcat: "tomcat",
    httpd: "httpd",
    mariadb: "mariadb",
    mysql: "mysql",
    postgres: "postgresql",
    mongo: "mongodb",
  };
  if (map[last]) return { product: map[last], distribution: null, version };
  if (/(openjdk|temurin|corretto|zulu|jdk|jre)/.test(last)) return { product: "java", distribution: javaDistribution(last).distribution, version };
  if (/oracle/.test(repo) && /database/.test(repo)) return { product: "oracle-database", distribution: null, version };
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Grouping

class Groups {
  readonly list: Group[] = [];

  find(product: ProductId, key: string): Group | undefined {
    return this.list.find((g) => g.product === product && g.key === key);
  }

  ofProduct(product: ProductId): Group[] {
    return this.list.filter((g) => g.product === product);
  }

  add(product: ProductId, key: string, home: string | null): Group {
    const existing = this.find(product, key);
    if (existing) return existing;
    const g: Group = {
      product,
      distribution: null,
      distributionWeak: true,
      key,
      home,
      homes: new Set(home ? [home] : []),
      version: null,
      minor: null,
      running: false,
      ports: new Set(),
      evidence: new Set(),
      packages: new Set(),
      services: new Set(),
      containerImage: null,
      javaHome: null,
      apps: new Set(),
      instances: new Set(),
      otherVersions: new Set(),
    };
    this.list.push(g);
    return g;
  }
}

function offerVersion(g: Group, version: { value: string; source: VersionSource } | null | undefined) {
  if (!version) return;
  if (!g.version || VERSION_RANK[version.source] < VERSION_RANK[g.version.source]) {
    if (g.version && g.version.value !== version.value) g.otherVersions.add(g.version.value);
    g.version = version;
  } else if (VERSION_RANK[version.source] === VERSION_RANK[g.version.source] && version.value !== g.version.value) {
    // Two equally good versions (two packages of one product): keep the highest, remember the other.
    if (compare(version.value, g.version.value) > 0) {
      g.otherVersions.add(g.version.value);
      g.version = version;
    } else g.otherVersions.add(version.value);
  }
}

function offerDistribution(g: Group, distribution: JavaDistribution | null | undefined, weak: boolean | undefined) {
  if (!distribution) return;
  if (!g.distribution || (g.distributionWeak && !weak) || (g.distribution === "unknown" && distribution !== "unknown")) {
    g.distribution = distribution;
    g.distributionWeak = Boolean(weak);
  }
}

const JVM_DIR = /^\/usr\/lib\/jvm\//;

// Linux distribution JDKs live in /usr/lib/jvm under several alias folders (jre, jre-17, java-17-openjdk-amd64,
// java-1.17.0-openjdk-amd64): they are one installation per major version.
function groupKey(hint: Hint): string {
  if (hint.product === "java" && hint.home && JVM_DIR.test(hint.home)) return `/usr/lib/jvm|${hint.minor ?? "?"}`;
  if (hint.product === "java" && !hint.home) return `/usr/lib/jvm|${hint.minor ?? "?"}`;
  // Distribution packages install several PHP versions side by side under /usr (php8.1, php8.2).
  if (hint.product === "php" && hint.home === "/usr") return `/usr|${hint.minor ?? "?"}`;
  if (hint.product === "postgresql" && hint.home === "/usr") return `/usr|${hint.minor ?? "?"}`;
  return hint.home ? homeKey(hint.home) : "?";
}

// Evidence without a version hint ("/usr/bin/php", "/usr/lib/jvm/jre") joins the only group of its product and
// prefix; when there is none it opens one, and when there are several it is dropped later.
function applyHint(groups: Groups, hint: Hint, evidence: Evidence, extra?: (g: Group) => void): Group {
  let key = groupKey(hint);
  if (key.endsWith("|?")) {
    const prefix = key.slice(0, -1);
    const candidates = groups.ofProduct(hint.product).filter((g) => g.key.startsWith(prefix) && !g.key.endsWith("|?"));
    if (candidates.length === 1) key = candidates[0].key;
  }
  const g = groups.add(hint.product, key, hint.home);
  if (hint.minor && !g.minor) g.minor = hint.minor;
  if (hint.home) g.homes.add(hint.home);
  if (hint.home && !g.home) g.home = hint.home;
  offerDistribution(g, hint.distribution, hint.distributionWeak);
  offerVersion(g, hint.version);
  g.evidence.add(evidence);
  extra?.(g);
  return g;
}

function ports(value: unknown): number[] {
  return String(value ?? "")
    .split(/[,\s]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
}

// Merge "|?" groups (no version hint) into the only versioned group of the same product and prefix, or drop them
// when the prefix has several versioned groups (we cannot tell which one they belong to).
function mergeLoose(groups: Groups) {
  for (const loose of [...groups.list].filter((g) => g.key.endsWith("|?"))) {
    const prefix = loose.key.slice(0, -1);
    const targets = groups.ofProduct(loose.product).filter((g) => g !== loose && g.key.startsWith(prefix));
    if (targets.length === 0) continue;
    if (targets.length === 1) {
      const t = targets[0];
      t.running ||= loose.running;
      loose.ports.forEach((p) => t.ports.add(p));
      loose.evidence.forEach((e) => t.evidence.add(e));
      loose.services.forEach((s) => t.services.add(s));
      loose.apps.forEach((a) => t.apps.add(a));
      offerVersion(t, loose.version);
      offerDistribution(t, loose.distribution, loose.distributionWeak);
      loose.homes.forEach((h) => t.homes.add(h));
      if (loose.home && !t.home) t.home = loose.home;
    }
    groups.list.splice(groups.list.indexOf(loose), 1);
  }
}

export function detectRuntimes(rows: RuntimeRow[], platform: string): RuntimeInstall[] {
  const windows = platform === "windows";
  const groups = new Groups();
  const by = (kind: string) => rows.filter((r) => text(r.evidence) === kind);

  // 1. Packages first: they give the most reliable versions and the Java distribution of each major. A Windows
  // program without an install location waits until the files and processes have made their groups.
  const homeless: { name: string; hint: Hint }[] = [];
  for (const r of by("package")) {
    const name = text(r.name);
    if (!name) continue;
    const hint = hintFromPackage(name, text(r.version), text(r.path), windows);
    if (!hint) continue;
    if (windows && !hint.home) homeless.push({ name, hint });
    else applyHint(groups, hint, "package", (g) => g.packages.add(name));
  }

  // 2. Files and processes.
  const tomcatJava = new Map<string, string>();
  for (const r of [...by("file"), ...by("process")]) {
    const name = text(r.name);
    const path = text(r.path);
    if (!name) continue;
    const process = text(r.evidence) === "process";
    const detail = text(r.detail);
    // A JVM started by Tomcat (-Dcatalina.home) runs Tomcat: the Tomcat home is running, the JDK is in use.
    if (process && /^javaw?(\.exe)?$/i.test(name) && detail && !/\.(jar|war)$/i.test(detail)) {
      const tomcat = applyHint(groups, { product: "tomcat", home: detail }, "process", (g) => {
        g.running = true;
        ports(r.ports).forEach((p) => g.ports.add(p));
      });
      if (path) tomcatJava.set(tomcat.key, parent(path, 2));
      const java = hintFromBinary(name, path, text(r.version));
      if (java) applyHint(groups, java, "process", (g) => (g.running = true));
      continue;
    }
    if (process && /^ora_pmon_/i.test(name)) {
      const hint = hintFromBinary(name, path, null);
      if (hint) applyHint(groups, hint, "process", (g) => {
        g.running = true;
        g.instances.add(name.slice("ora_pmon_".length));
      });
      continue;
    }
    if (!process && text(r.detail) === "symlink") continue;
    const hint = hintFromBinary(name, path, text(r.version));
    if (!hint) continue;
    if (process && hint.product === "php" && detail) hint.minor ??= phpMinor(detail);
    applyHint(groups, hint, process ? "process" : "file", (g) => {
      if (!process) return;
      g.running = true;
      ports(r.ports).forEach((p) => g.ports.add(p));
      if (detail && /\.(jar|war)$/i.test(detail)) g.apps.add(segments(detail).at(-1) ?? detail);
    });
  }
  for (const [key, javaHome] of tomcatJava) {
    const g = groups.find("tomcat", key);
    if (g) g.javaHome = javaHome;
  }

  // Windows programs without a location join the only installation of their product (and Java distribution),
  // else they are an installation of their own.
  for (const { name, hint } of homeless) {
    const candidates = groups
      .ofProduct(hint.product)
      .filter((g) => hint.product !== "java" || !hint.distribution || g.distribution === hint.distribution || g.distributionWeak);
    const g = candidates.length === 1 ? candidates[0] : groups.add(hint.product, `program:${name.toLowerCase()}`, null);
    if (hint.minor && !g.minor) g.minor = hint.minor;
    offerDistribution(g, hint.distribution, hint.distributionWeak);
    offerVersion(g, hint.version);
    g.evidence.add("package");
    g.packages.add(name);
  }

  // 3. Registry (Windows Oracle homes).
  for (const r of by("registry")) {
    if (text(r.name) !== "ORACLE_HOME" || !text(r.path)) continue;
    const home = text(r.path)!.replace(/[\\/]+$/, "");
    const release = home.match(/product[\\/](\d+(?:\.\d+)+)[\\/]/i)?.[1] ?? null;
    applyHint(groups, { product: "oracle-database", home, version: release ? { value: release, source: "folder" } : null }, "registry");
  }
  for (const r of by("registry")) {
    if (text(r.name) !== "ORACLE_SID" || !text(r.path)) continue;
    groups.ofProduct("oracle-database").forEach((g) => g.instances.add(text(r.path)!));
  }

  // 4. Containers: one installation each, version from the image tag.
  for (const r of by("container")) {
    const name = text(r.name)?.replace(/^\//, "");
    const image = text(r.path);
    if (!name || !image) continue;
    const p = imageProduct(image);
    if (!p) continue;
    const g = groups.add(p.product, `container:${name.toLowerCase()}`, null);
    g.evidence.add("container");
    g.containerImage = image;
    g.running = text(r.detail)?.toLowerCase() === "running";
    offerDistribution(g, p.distribution, false);
    offerVersion(g, p.version ? { value: p.version, source: "container" } : null);
  }

  mergeLoose(groups);

  // 5. Services: attach to the product's groups; a service whose product has no files makes its own entry.
  for (const r of by("service")) {
    const name = text(r.name);
    if (!name) continue;
    const product = serviceProduct(name);
    if (!product) continue;
    const state = (text(r.detail) ?? "").toLowerCase();
    const active = state === "active" || state === "running";
    const targets = groups.ofProduct(product).filter((g) => !g.key.startsWith("container:"));
    if (targets.length === 0) {
      if (!active) continue;
      const g = groups.add(product, `service:${name.toLowerCase()}`, null);
      g.evidence.add("service");
      g.services.add(name);
      g.running = true;
      continue;
    }
    for (const g of targets) {
      g.evidence.add("service");
      g.services.add(name);
      if (active && targets.length === 1) g.running = true;
    }
  }

  // PHP inside Apache (mod_php) runs when Apache runs.
  const apacheRunning = groups.ofProduct("httpd").some((g) => g.running);
  for (const g of groups.ofProduct("php")) {
    if (apacheRunning && [...g.packages].some((p) => p.startsWith("libapache2-mod-php") || p === "php")) g.running = true;
  }

  // 6. Installers left on disk give the version of manual installs that have no better source.
  const installers = new Map<ProductId, Set<string>>();
  for (const r of by("installer")) {
    const name = text(r.name);
    const hint = name ? installerHint(name) : null;
    if (hint) installers.set(hint.product, (installers.get(hint.product) ?? new Set()).add(hint.version));
  }
  for (const [product, versions] of installers) {
    const unversioned = groups.ofProduct(product).filter((g) => !g.version && !g.key.startsWith("container:"));
    if (unversioned.length === 0) continue;
    const sorted = [...versions].sort(compare);
    for (const g of unversioned) {
      if (sorted.length === 1) {
        offerVersion(g, { value: sorted[0], source: "installer" });
        g.evidence.add("installer");
      } else sorted.forEach((v) => g.otherVersions.add(v));
    }
  }

  return groups.list
    .map((g) => toInstall(g))
    .sort((a, b) => a.matchKey.localeCompare(b.matchKey) || a.scopeKey.localeCompare(b.scopeKey));
}

// One stable home for a Linux JDK whatever folder the evidence named (jre, jre-17, java-17-openjdk-amd64): the
// shortest folder of the distribution's own name, else the shortest one. A home that moved would be a false change.
function jvmHome(g: Group, distribution: JavaDistribution): string | null {
  const homes = [...g.homes].sort((a, b) => a.length - b.length || a.localeCompare(b));
  const own = homes.filter((h) => !javaDistribution(h).weak && javaDistribution(h).distribution === distribution);
  return own[0] ?? homes[0] ?? g.home;
}

function toInstall(g: Group): RuntimeInstall {
  const distribution = g.product === "java" ? (g.distribution ?? "unknown") : null;
  const home = distribution && g.key.startsWith("/usr/lib/jvm|") ? jvmHome(g, distribution) : g.home;
  const java = distribution ? JAVA[distribution] : null;
  const info = PRODUCTS[g.product];
  // Linux JDK groups are keyed by major version; their scope is the major (stable across alias folders).
  return {
    product: g.product,
    distribution,
    matchKey: distribution ? `java:${distribution}` : g.product,
    name: java?.name ?? info.name,
    vendor: java ? java.vendor : info.vendor,
    scopeKey: g.key,
    home,
    // Without a better source, the major (or major.minor) of an alias folder or a binary name is the version.
    version: g.version?.value ?? g.minor,
    versionSource: g.version?.source ?? (g.minor ? "folder" : null),
    running: g.running,
    ports: [...g.ports].sort((a, b) => a - b),
    evidence: [...g.evidence].sort(),
    packages: [...g.packages].sort(),
    services: [...g.services].sort(),
    containerImage: g.containerImage,
    javaHome: g.javaHome,
    apps: [...g.apps].sort(),
    instances: [...g.instances].sort(),
    otherVersions: [...g.otherVersions].filter((v) => v !== g.version?.value).sort(compare),
  };
}
