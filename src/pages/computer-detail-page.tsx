import { useCallback, useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { CircleCheck, CircleMinus, History, Loader2, Monitor, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CategoryTag, categoryFromRow } from "@/components/shared/category-tag";
import { ClassBadge } from "@/features/policy/class-badge";
import { toCategoryOrigin } from "@/components/shared/change-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { ErrorLine } from "@/components/shared/error-line";
import { DateInput, Field } from "@/components/shared/filters";
import { Eyebrow } from "@/components/shared/eyebrow";
import { PageHeader } from "@/components/shared/page-header";
import { ServerDataTable, type ServerColumnDef, type ServerPageRequest } from "@/components/shared/server-data-table";
import { asScanStatus, StatusBadge } from "@/components/shared/status-badge";
import { useAuth } from "@/features/auth/auth-context";
import { useCanContribute } from "@/features/dictionary/api";
import { EditContextButton, useCanEditContext } from "@/features/inventory/computer-context";
import { ReclassifyDialog, type ReclassifyTarget } from "@/features/dictionary/reclassify-dialog";
import {
  fetchChanges,
  fetchComputer,
  fetchComputerTasks,
  fetchHardware,
  fetchInstallations,
  scanNow,
  type ChangeFilters,
  type InstallationFilters,
  type InstallationRow,
} from "@/features/inventory/api";
import { endOfDayIso, formatDate, formatDateTime } from "@/lib/format";
import { label, PLATFORM_LABEL, SOURCE_LABEL, VERSION_SOURCE_LABEL } from "@/lib/labels";
import { useLoad } from "@/lib/use-load";
import { CHANGE_COLUMNS } from "@/features/inventory/change-columns";
import { VulnSummary } from "@/features/vulns/vuln-badges";

// Memory in binary units (16 GB = 16 GiB, as the OS shows it); disks in decimal units, as vendors sell them.
const bytes = (value: unknown, binary = false) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const giga = binary ? 1024 ** 3 : 1e9;
  const tera = giga * (binary ? 1024 : 1000);
  return n >= tera ? `${(n / tera).toFixed(1)} TB` : `${Math.round(n / giga)} GB`;
};

// Class of this installation's (title, version) under the published policy (Phase 9).
const policyCell: ServerColumnDef<InstallationRow> = {
  id: "policy",
  header: "Policy",
  enableSorting: false,
  cell: ({ row }) => <ClassBadge cls={row.original.policy_class} size="sm" />,
};

// Known vulnerabilities of this installation's (title, version) today (Phase 10b).
const vulnCell: ServerColumnDef<InstallationRow> = {
  id: "vulns",
  header: "Vulnerabilities",
  enableSorting: false,
  cell: ({ row }) => <VulnSummary vulns={row.original.vulns ?? 0} kev={row.original.vulns_kev ?? 0} possible={row.original.vulns_possible ?? 0} maxCvss={row.original.max_cvss} />,
};

const categoryCell: ServerColumnDef<InstallationRow> = {
  accessorKey: "level2_name",
  header: "Category",
  cell: ({ row }) => (
    <CategoryTag category={categoryFromRow(row.original)} origin={toCategoryOrigin(row.original.origin, row.original.method, row.original.confidence)} />
  ),
};

function signals(row: InstallationRow) {
  const attrs = (row.attrs ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (typeof attrs.update_url === "string" && attrs.update_url.startsWith("http://")) out.push("Update over HTTP");
  if (Array.isArray(attrs.stale_folders) && attrs.stale_folders.length) out.push("Old versions on disk");
  return out;
}

const EXTENSION_COLUMNS: ServerColumnDef<InstallationRow>[] = [
  {
    accessorKey: "canonical_name",
    header: "Extension",
    cell: ({ row }) => (
      <div className="flex flex-col gap-0.5">
        <Link to={`/software/${row.original.title_id}`}>{row.original.canonical_name}</Link>
        <span className="font-mono text-xs text-text-muted">{row.original.external_id}</span>
      </div>
    ),
  },
  {
    accessorKey: "source",
    header: "Browser · profile",
    cell: ({ row }) => {
      const profile = (row.original.attrs as Record<string, unknown> | null)?.profile;
      return `${label(SOURCE_LABEL, row.original.source)}${typeof profile === "string" && profile ? ` · ${profile}` : ""}`;
    },
  },
  {
    accessorKey: "username",
    header: "User",
    cell: ({ row }) => (row.original.user_masked ? <span className="text-text-muted">Hidden</span> : (row.original.username ?? "—")),
  },
  { accessorKey: "version", header: "Version" },
  categoryCell,
  policyCell,
  vulnCell,
  {
    id: "signals",
    header: "Signals",
    enableSorting: false,
    cell: ({ row }) => {
      const list = signals(row.original);
      return list.length ? (
        <div className="flex flex-wrap gap-1">
          {list.map((s) => (
            <Badge key={s} color="medium" soft>
              {s}
            </Badge>
          ))}
        </div>
      ) : (
        <span className="text-text-muted">—</span>
      );
    },
  },
];

const PROGRAM_COLUMNS: ServerColumnDef<InstallationRow>[] = [
  {
    accessorKey: "canonical_name",
    header: "Program",
    cell: ({ row }) => <Link to={`/software/${row.original.title_id}`}>{row.original.canonical_name}</Link>,
  },
  { accessorKey: "vendor", header: "Publisher", enableSorting: false, cell: ({ getValue }) => (getValue() as string | null) ?? "—" },
  { accessorKey: "version", header: "Version" },
  categoryCell,
  policyCell,
  vulnCell,
  {
    accessorKey: "valid_from",
    header: "In inventory since",
    cell: ({ getValue }) => formatDate(getValue() as string),
  },
];

const PACKAGE_COLUMNS: ServerColumnDef<InstallationRow>[] = [
  {
    accessorKey: "canonical_name",
    header: "Package",
    cell: ({ row }) => <Link to={`/software/${row.original.title_id}`}>{row.original.canonical_name}</Link>,
  },
  { accessorKey: "source", header: "Manager", cell: ({ getValue }) => label(SOURCE_LABEL, getValue() as string) },
  { accessorKey: "version", header: "Version" },
  { accessorKey: "path", header: "Path", enableSorting: false, cell: ({ getValue }) => <span className="font-mono text-xs">{(getValue() as string | null) ?? "—"}</span> },
  categoryCell,
  policyCell,
  vulnCell,
];

type RuntimeAttrs = { version_source?: string | null; running?: boolean; ports?: number[]; services?: string[]; container_image?: string | null };

// Runtimes and database servers (inv.runtimes): whether the version is confirmed, running state and ports.
const RUNTIME_COLUMNS: ServerColumnDef<InstallationRow>[] = [
  {
    accessorKey: "canonical_name",
    header: "Runtime",
    cell: ({ row }) => <Link to={`/software/${row.original.title_id}`}>{row.original.canonical_name}</Link>,
  },
  {
    accessorKey: "version",
    header: "Version",
    cell: ({ row }) => {
      const attrs = (row.original.attrs ?? {}) as RuntimeAttrs;
      return (
        <div className="flex flex-col gap-0.5">
          <span>{row.original.version ?? "Not confirmed"}</span>
          <span className="text-xs text-text-muted">
            {row.original.version ? label(VERSION_SOURCE_LABEL, attrs.version_source) : "Run the version command in Live Response"}
          </span>
        </div>
      );
    },
  },
  {
    id: "running",
    header: "State",
    enableSorting: false,
    cell: ({ row }) => {
      const attrs = (row.original.attrs ?? {}) as RuntimeAttrs;
      const Icon = attrs.running ? CircleCheck : CircleMinus;
      return (
        <div className="flex flex-col gap-0.5">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Icon className="size-4" aria-hidden="true" />
            {attrs.running ? "Running" : "Not running"}
          </span>
          {attrs.ports?.length ? <span className="text-xs text-text-muted">Port {attrs.ports.join(", ")}</span> : null}
        </div>
      );
    },
  },
  {
    accessorKey: "path",
    header: "Where",
    enableSorting: false,
    cell: ({ row }) => {
      const attrs = (row.original.attrs ?? {}) as RuntimeAttrs;
      const where = attrs.container_image ? `Container ${attrs.container_image}` : (row.original.path ?? attrs.services?.join(", ") ?? "—");
      return <span className="font-mono text-xs break-all">{where}</span>;
    },
  },
  policyCell,
  vulnCell,
];

export function ComputerDetailPage() {
  const { id = "" } = useParams();
  const { profile } = useAuth();
  const [asOfDate, setAsOfDate] = useState("");
  const [scanning, setScanning] = useState(false);
  const asOf = asOfDate ? endOfDayIso(asOfDate) : null;

  const computer = useLoad(`computer:${id}`, () => fetchComputer(id));
  const tasks = useLoad(`tasks:${id}`, () => fetchComputerTasks(id));
  const hardware = useLoad(`hardware:${id}:${asOf}`, () => fetchHardware(id, asOf));

  const installationFetch = useCallback(
    (request: ServerPageRequest<InstallationFilters>) => fetchInstallations(request.filters, request),
    [],
  );
  const changeFetch = useCallback((request: ServerPageRequest<ChangeFilters>) => fetchChanges(request.filters, request), []);
  const canContribute = useCanContribute();
  const canEditContext = useCanEditContext();
  const [reclassifying, setReclassifying] = useState<ReclassifyTarget | null>(null);
  const extensionColumns = useMemo<ServerColumnDef<InstallationRow>[]>(
    () =>
      canContribute
        ? [
            ...EXTENSION_COLUMNS,
            {
              id: "actions",
              header: () => <span className="sr-only">Actions</span>,
              enableSorting: false,
              cell: ({ row }) => (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Request reclassification of ${row.original.canonical_name}`}
                  onClick={() =>
                    setReclassifying({
                      titleId: row.original.title_id ?? "",
                      name: row.original.canonical_name ?? "",
                      currentCategory: row.original.level2_name ? `${row.original.level1_name} / ${row.original.level2_name}` : null,
                    })
                  }
                >
                  Reclassify
                </Button>
              ),
            },
          ]
        : EXTENSION_COLUMNS,
    [canContribute],
  );
  const extensionFilters = useMemo<InstallationFilters>(() => ({ computerId: id, domains: ["extensions", "ide_extensions"], asOf }), [id, asOf]);
  const programFilters = useMemo<InstallationFilters>(() => ({ computerId: id, domains: ["programs"], asOf }), [id, asOf]);
  const packageFilters = useMemo<InstallationFilters>(() => ({ computerId: id, domains: ["packages"], asOf }), [id, asOf]);
  const runtimeFilters = useMemo<InstallationFilters>(() => ({ computerId: id, domains: ["runtimes"], asOf }), [id, asOf]);
  const historyFilters = useMemo<ChangeFilters>(
    () => ({ tenantId: null, change: "", kind: "", category: "", from: null, to: null, search: "", computerId: id }),
    [id],
  );

  const c = computer.data;
  if (computer.error) return <ErrorLine message={computer.error} />;
  if (!computer.loading && !c) {
    return (
      <>
        <PageHeader eyebrow="Computer" title="Computer not found" />
        <EmptyState icon={Monitor} title="This computer does not exist or is not in your tenants" />
      </>
    );
  }

  async function onScanNow() {
    setScanning(true);
    try {
      const n = await scanNow(id);
      toast.success(`Scan requested: ${n} quer${n === 1 ? "y" : "ies"} will run with priority`);
      tasks.reload();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not request the scan");
    } finally {
      setScanning(false);
    }
  }

  const system = hardware.data?.find((h) => h.domain === "hardware")?.attrs as Record<string, string | null> | undefined;
  const disks = (hardware.data ?? []).filter((h) => h.domain === "disks");
  // Windows patches from the Data Lake, newest install first; rows with no date go last.
  const patches = (hardware.data ?? [])
    .filter((h) => h.domain === "patches")
    .map((h) => h.attrs as Record<string, string | null>)
    .sort((a, b) => (b.installed_at ?? "").localeCompare(a.installed_at ?? ""));

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-[1_1_520px] flex-col gap-3">
          <Eyebrow tone="brand" tick>{c ? label(PLATFORM_LABEL, c.platform) : "Computer"}</Eyebrow>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="m-0 text-[28px] break-all sm:text-4xl">{c?.hostname ?? "…"}</h1>
            {c ? <StatusBadge status={asScanStatus(c.cycle_status)} label={c.cycle_status === "error" ? "Query error" : undefined} /> : null}
          </div>
          {c ? (
            <p className="m-0 text-sm text-text-muted">
              {[c.os_name, c.os_version].filter(Boolean).join(" ")} · User {c.user_masked ? "hidden" : (c.associated_user ?? "—")} · Last seen{" "}
              {c.last_seen_at ? formatDateTime(c.last_seen_at) : "—"} · Last collected {c.last_collected_at ? formatDateTime(c.last_collected_at) : "never"}
              {c.data_lake_snapshot_at ? ` · Data Lake snapshot ${formatDateTime(c.data_lake_snapshot_at)}` : null}
              {c.os_eol_status === "eol" || c.os_eol_status === "ending_soon"
                ? ` · OS support: ${c.os_eol_status === "eol" ? `End of life${c.os_eol_from ? ` since ${c.os_eol_from}` : ""}` : `Ends ${c.os_eol_from ?? "soon"}`}`
                : null}
            </p>
          ) : null}
          {c ? (
            <p className="m-0 text-sm text-text-muted">
              Owner {c.owner ?? "—"} · Department {c.department ?? "—"} · Criticality {c.criticality ?? "—"} · Scope {c.scope_tags?.length ? c.scope_tags.join(", ") : "—"}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-3">
          {(profile?.role === "admin" || profile?.role === "operator") && c ? (
            <>
              {canEditContext ? (
                <EditContextButton
                  computerId={id}
                  values={{ owner: c.owner, department: c.department, criticality: c.criticality, scope_tags: c.scope_tags ?? [] }}
                  onSaved={computer.reload}
                />
              ) : null}
              <Button size="sm" onClick={() => void onScanNow()} disabled={scanning}>
                {scanning ? <Loader2 className="animate-spin" aria-hidden="true" /> : <RefreshCw aria-hidden="true" />}
                Scan now
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <Field label="Inventory as of" htmlFor="as-of" className="w-48">
          <DateInput id="as-of" value={asOfDate} onChange={setAsOfDate} />
        </Field>
        {asOfDate ? (
          <Button variant="ghost" size="sm" onClick={() => setAsOfDate("")}>
            Back to today
          </Button>
        ) : null}
        {asOfDate ? <p className="m-0 pb-2 text-sm text-text-muted">Showing what was installed at the end of {formatDate(asOf!)}.</p> : null}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(340px,1fr)_minmax(0,2.75fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card className="gap-4 px-6">
            <Eyebrow>Hardware</Eyebrow>
            {hardware.loading ? <Skeleton className="h-24 w-full" /> : null}
            {!hardware.loading && !system ? <p className="m-0 text-sm text-text-muted">No hardware collected for this date.</p> : null}
            {system ? (
              <dl className="m-0 grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[5.5rem_minmax(0,1fr)] sm:gap-y-2.5">
                <dt className="text-text-muted">Model</dt>
                <dd className="m-0">{[system.hardware_vendor, system.hardware_model].filter(Boolean).join(" ") || "—"}</dd>
                <dt className="text-text-muted">Serial</dt>
                <dd className="m-0 font-mono break-all">{system.hardware_serial ?? "—"}</dd>
                <dt className="text-text-muted">CPU</dt>
                <dd className="m-0">
                  {system.cpu_brand ?? "—"}
                  {system.cpu_logical_cores ? ` · ${system.cpu_physical_cores ?? "?"} cores / ${system.cpu_logical_cores} threads` : ""}
                </dd>
                <dt className="text-text-muted">Memory</dt>
                <dd className="m-0">{bytes(system.physical_memory, true)}</dd>
                <dt className="text-text-muted">OS</dt>
                <dd className="m-0">{[system.os_name, system.os_version, system.arch].filter(Boolean).join(" · ") || "—"}</dd>
                <dt className="text-text-muted">BIOS</dt>
                <dd className="m-0">{[system.bios_vendor, system.bios_version, system.bios_date].filter(Boolean).join(" · ") || "—"}</dd>
                {disks.map((d) => {
                  const a = d.attrs as Record<string, string | null>;
                  return (
                    <div key={d.item_key} className="contents">
                      <dt className="text-text-muted">Disk</dt>
                      <dd className="m-0 flex min-w-0 flex-col">
                        <span className="font-mono text-[13px] break-all">{d.item_key}</span>
                        <span>
                          {[...new Set([a.type, a.file_system].filter(Boolean))].join(" · ")} · {bytes(a.size)} · {bytes(a.free_space)} free
                        </span>
                      </dd>
                    </div>
                  );
                })}
              </dl>
            ) : null}
          </Card>
          <Card className="gap-4 px-6">
            <Eyebrow>Collected this cycle</Eyebrow>
            {tasks.loading ? <Skeleton className="h-24 w-full" /> : null}
            {tasks.data && tasks.data.length === 0 ? <p className="m-0 text-sm text-text-muted">No task in the open cycle.</p> : null}
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {(tasks.data ?? []).map((t) => (
                <li key={t.query_name} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-mono text-[13px]">{t.query_name}</span>
                  <span className="flex flex-col items-end gap-0.5">
                    <StatusBadge status={asScanStatus(t.status)} label={t.status === "error" ? "Query error" : undefined} />
                    {t.status === "retry_scheduled" && t.next_attempt_at ? (
                      <span className="text-xs text-text-muted">Next {formatDateTime(t.next_attempt_at)}</span>
                    ) : null}
                    {(t.status === "error" || t.status === "skipped") && t.last_error ? (
                      <span className="max-w-72 truncate text-xs text-text-muted" title={t.last_error}>
                        {t.last_error}
                      </span>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
          {patches.length > 0 ? (
            <Card className="gap-4 px-6">
              <h2 className="m-0">
                <Eyebrow>Patches</Eyebrow>
              </h2>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>KB</TableHead>
                    <TableHead>Title</TableHead>
                    <TableHead>Installed</TableHead>
                    <TableHead>Installed by</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {patches.slice(0, 100).map((p, i) => (
                    <TableRow key={i}>
                      <TableCell className="font-mono">{p.kb ?? "—"}</TableCell>
                      <TableCell>{p.title ?? "—"}</TableCell>
                      <TableCell>{p.installed_at ? p.installed_at.slice(0, 10) : "—"}</TableCell>
                      <TableCell>{p.installed_by ?? "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
              {patches.length > 100 ? <p className="m-0 text-xs text-text-muted">Showing the newest 100 of {patches.length} patches.</p> : null}
            </Card>
          ) : null}
        </div>
        <Card className="min-w-0 gap-0 p-0">
          <Tabs defaultValue="extensions" className="gap-0">
            <div className="px-6 pt-5 pb-5">
          <TabsList aria-label="Inventory">
            <TabsTrigger value="extensions">Extensions</TabsTrigger>
            <TabsTrigger value="programs">Programs</TabsTrigger>
            <TabsTrigger value="packages">Packages</TabsTrigger>
            <TabsTrigger value="runtimes">Runtimes</TabsTrigger>
            <TabsTrigger value="history">
              <History className="size-4" aria-hidden="true" />
              History
            </TabsTrigger>
          </TabsList>
            </div>
        <TabsContent value="extensions">
          <ServerDataTable label="Extensions" columns={extensionColumns} fetchPage={installationFetch} filters={extensionFilters} getRowId={(r) => r.id ?? ""} flush />
          <ReclassifyDialog target={reclassifying} onOpenChange={(open) => !open && setReclassifying(null)} onRequested={() => setReclassifying(null)} />
        </TabsContent>
        <TabsContent value="programs">
          <ServerDataTable label="Programs" columns={PROGRAM_COLUMNS} fetchPage={installationFetch} filters={programFilters} getRowId={(r) => r.id ?? ""} flush />
        </TabsContent>
        <TabsContent value="packages">
          <ServerDataTable label="Packages" columns={PACKAGE_COLUMNS} fetchPage={installationFetch} filters={packageFilters} getRowId={(r) => r.id ?? ""} flush />
        </TabsContent>
        <TabsContent value="runtimes">
          <ServerDataTable
            label="Runtimes and database servers"
            columns={RUNTIME_COLUMNS}
            fetchPage={installationFetch}
            filters={runtimeFilters}
            getRowId={(r) => r.id ?? ""}
            flush
            empty={
              <EmptyState
                icon={Monitor}
                title="No runtime or database server found"
                description="Java, PHP, Node.js, Tomcat, Apache, MariaDB, MySQL, PostgreSQL, MongoDB and Oracle Database are looked for on Windows and Linux."
              />
            }
          />
        </TabsContent>
        <TabsContent value="history">
          <ServerDataTable
            label="History"
            columns={CHANGE_COLUMNS}
            fetchPage={changeFetch}
            filters={historyFilters}
            getRowId={(r) => r.id ?? ""}
            initialSorting={[{ id: "detected_at", desc: true }]}
            flush
            empty={<EmptyState icon={History} title="No changes yet" description="Changes are recorded from the second collection of each query on." />}
          />
        </TabsContent>
          </Tabs>
        </Card>
      </div>
    </>
  );
}
