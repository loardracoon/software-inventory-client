// Computers › row preview drawer (one click on a row), following design/mock/Computers.dc.html: host and tags,
// scan status with "Open computer", owner and department, hardware, policy classes and CVEs as mini widgets,
// and the subcategories that need attention. The full page opens on double click or with "Open computer".
import { Link } from "react-router";
import { Check, Clock, Minus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { AttentionBadge } from "@/components/shared/category-tag";
import type { AttentionCategory, VulnCounts } from "@/components/shared/attention-icons";
import { OverviewWidget, type WidgetSegment } from "@/components/shared/overview-widget";
import { EditContextButton, useCanEditContext } from "@/features/inventory/computer-context";
import { fetchComputerPolicyCounts, fetchHardware, type ComputerRow, type PolicyClassCounts } from "@/features/inventory/api";
import { formatDate, formatDateTime, formatNumber } from "@/lib/format";
import { label, PLATFORM_LABEL } from "@/lib/labels";
import { useLoad } from "@/lib/use-load";
import { cn } from "@/lib/utils";

const plural = (n: number, one: string, many = `${one}s`) => `${formatNumber(n)} ${n === 1 ? one : many}`;

// Memory in binary units (as the OS shows it); disks in decimal units (as vendors sell them).
const bytes = (value: unknown, binary = false) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "—";
  const giga = binary ? 1024 ** 3 : 1e9;
  const tera = giga * (binary ? 1024 : 1000);
  return n >= tera ? `${(n / tera).toFixed(1)} TB` : `${Math.round(n / giga)} GB`;
};

// Short OS tag, e.g. "Windows 11 Pro" -> WIN11, "Windows Server 2022" -> WS2022, macOS 15.1 -> MACOS15.
function osTag(row: ComputerRow): string | null {
  const name = row.os_name ?? "";
  const server = name.match(/Windows Server (\d{4})( R2)?/i);
  if (server) return `WS${server[1]}${server[2] ? "R2" : ""}`;
  const win = name.match(/Windows (\d+)/i);
  if (win) return `WIN${win[1]}`;
  if (row.platform === "macos") return `MACOS${(row.os_version ?? "").split(".")[0]}`;
  const first = name.split(/\s+/)[0];
  return first ? `${first}${(row.os_version ?? "").split(".")[0]}`.toUpperCase() : null;
}

type Tag = { label: string; title: string; className: string };

function tagsOf(row: ComputerRow, vulns: VulnCounts | null, attention: AttentionCategory[]): Tag[] {
  const plain = "bg-surface-subtle text-text-strong ring-1 ring-border-subtle ring-inset";
  const tags: Tag[] = [{ label: label(PLATFORM_LABEL, row.platform).toUpperCase(), title: label(PLATFORM_LABEL, row.platform), className: plain }];
  const os = osTag(row);
  if (os) tags.push({ label: os, title: [row.os_name, row.os_version].filter(Boolean).join(" "), className: plain });
  if (vulns && (vulns.critical > 0 || vulns.kev > 0)) {
    tags.push({ label: "VULN", title: `${plural(vulns.critical, "critical CVE")} · ${formatNumber(vulns.kev)} known exploited`, className: "bg-status-critical text-on-status-critical" });
  }
  if (attention.some((a) => a.attention === "not_allowed")) tags.push({ label: "NOT ALLOWED", title: "Software set to Not allowed", className: "bg-status-critical text-on-status-critical" });
  if (attention.some((a) => a.attention === "review")) tags.push({ label: "REVIEW", title: "Software set to Review", className: "bg-status-high text-on-status" });
  return tags;
}

// Scan status as an icon in a filled circle plus words; the shape differs per state, not only the colour.
function scanState(row: ComputerRow): { label: string; sub: string; icon: typeof Check; className: string } {
  const status = row.cycle_status === "no_response" ? "retry_scheduled" : row.cycle_status;
  if (status === "collected") {
    return { label: "Collected", sub: row.last_collected_at ? formatDateTime(row.last_collected_at) : "", icon: Check, className: "bg-status-safe text-dark-blue" };
  }
  if (status === "retry_scheduled") {
    return { label: "Retry scheduled", sub: row.next_attempt_at ? `Next attempt ${formatDateTime(row.next_attempt_at)}` : "", icon: Clock, className: "bg-alert-orange text-dark-blue" };
  }
  if (status === "error") return { label: "Query error", sub: row.last_error ?? "", icon: X, className: "bg-alert-red text-white" };
  const words: Record<string, string> = { pending: "Waiting", dispatched: "Dispatched", missed: "Missed", skipped: "Skipped" };
  return {
    label: words[status ?? ""] ?? "Not scheduled",
    sub: row.last_collected_at ? `Last collected ${formatDateTime(row.last_collected_at)}` : "Never collected",
    icon: Minus,
    className: "bg-transparent text-text-muted ring-2 ring-slate ring-inset",
  };
}

function Eyebrow({ children, inverse = false }: { children: React.ReactNode; inverse?: boolean }) {
  return (
    <span className={cn("font-display text-[11px] leading-none font-semibold tracking-[0.1em] uppercase", inverse ? "text-text-on-inverse" : "text-text-strong")}>
      {children}
    </span>
  );
}

function HardwareCard({ computerId }: { computerId: string }) {
  const hardware = useLoad(`drawer-hardware:${computerId}`, () => fetchHardware(computerId, null));
  const rows = hardware.data ?? [];
  const systemRow = rows.find((h) => h.domain === "hardware");
  const system = systemRow?.attrs as Record<string, string | null> | undefined;
  const disks = rows.filter((h) => h.domain === "disks");
  return (
    <section aria-label="Hardware" className="rounded-lg border border-border-subtle bg-surface-raised px-5 py-[18px] shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <Eyebrow>Hardware</Eyebrow>
        {systemRow?.valid_from ? (
          <span className="rounded-full border border-border-subtle bg-surface-subtle px-2.5 py-[3px] text-xs font-semibold whitespace-nowrap text-text-strong">
            Since {formatDate(systemRow.valid_from)}
          </span>
        ) : null}
      </div>
      {hardware.loading ? <Skeleton className="h-32 w-full" /> : null}
      {!hardware.loading && !system ? <p className="m-0 text-sm text-text-muted">No hardware collected yet.</p> : null}
      {system ? (
        <dl className="m-0 grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[13px]">
          {(
            [
              ["Manufacturer", system.hardware_vendor],
              ["Model", system.hardware_model],
              ["Serial", system.hardware_serial, "font-mono text-xs"],
              ["CPU", [system.cpu_brand, system.cpu_logical_cores ? `${system.cpu_physical_cores ?? "?"} cores, ${system.cpu_logical_cores} threads` : null].filter(Boolean).join(" · ")],
              ["Memory", bytes(system.physical_memory, true)],
              ...disks.map((d) => {
                const a = d.attrs as Record<string, string | null>;
                const free = Number(a.free_space) && Number(a.size) ? ` · ${Math.round((100 * Number(a.free_space)) / Number(a.size))}% free` : "";
                return [`Disk ${d.item_key}`, `${bytes(a.size)}${free}${a.file_system ? ` · ${a.file_system}` : ""}`];
              }),
              ["BIOS", [system.bios_vendor, system.bios_version, system.bios_date].filter(Boolean).join(" · ")],
              ["OS build", [system.os_version, system.arch].filter(Boolean).join(" · ")],
            ] as [string, string | null | undefined, string?][]
          ).map(([term, value, cls]) => (
            <div key={term} className="contents">
              <dt className="text-text-muted">{term}</dt>
              <dd className={cn("m-0 text-text-strong", cls)}>{value || "—"}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </section>
  );
}

function policySegments(c: PolicyClassCounts): WidgetSegment[] {
  return [
    { key: "unsanctioned_app", label: "Unsanctioned", n: c.unsanctioned_app, color: "var(--class-unsanctioned)" },
    { key: "tolerated_app", label: "Tolerated", n: c.tolerated_app, color: "var(--class-tolerated)" },
    { key: "sanctioned_app", label: "Sanctioned", n: c.sanctioned_app, color: "var(--class-sanctioned)" },
    { key: "core_system", label: "Core system", n: c.core_system, color: "var(--class-core)" },
  ];
}

function cveSegments(v: VulnCounts): WidgetSegment[] {
  const rows = (severity: string) =>
    (v.top ?? [])
      .filter((t) => (t.severity ?? "").toUpperCase() === severity && !t.uncertain)
      .slice(0, 3)
      .map((t) => ({ label: t.id, sub: t.kev ? "Known exploited" : t.title, critical: t.kev, value: t.score != null ? Number(t.score).toFixed(1) : undefined }));
  return [
    { key: "critical", label: "Critical", n: v.critical, meta: v.kev ? `${formatNumber(v.kev)} known exploited on this computer` : undefined, rows: rows("CRITICAL") },
    { key: "high", label: "High", n: v.high, rows: rows("HIGH") },
    { key: "medium", label: "Medium", n: v.medium, rows: rows("MEDIUM") },
    { key: "low", label: "Low", n: v.low, rows: rows("LOW") },
  ];
}

function MiniWidgets({ row, vulns }: { row: ComputerRow; vulns: VulnCounts | null }) {
  const policy = useLoad(`drawer-policy:${row.id}`, () => fetchComputerPolicyCounts(row.id ?? ""));
  const p = policy.data;
  const classified = p ? p.core_system + p.sanctioned_app + p.tolerated_app + p.unsanctioned_app : 0;
  const cves = vulns ? vulns.critical + vulns.high + vulns.medium + vulns.low : 0;
  return (
    <div className="grid grid-cols-2 gap-3">
      <OverviewWidget
        compact
        loading={policy.loading}
        value={formatNumber(classified)}
        unit="Apps"
        caption={p && p.none > 0 ? `by policy class · ${formatNumber(p.none)} not evaluated` : "by policy class"}
        noun="installations"
        segments={p && classified > 0 ? policySegments(p) : []}
      />
      <OverviewWidget
        compact
        value={formatNumber(cves)}
        unit="CVEs"
        caption="open on this computer"
        noun="CVEs"
        ramp="red"
        segments={vulns && cves > 0 ? cveSegments(vulns) : []}
      />
    </div>
  );
}

function AttentionCard({ attention }: { attention: AttentionCategory[] }) {
  const rows = attention.filter((a) => a.attention === "review" || a.attention === "not_allowed");
  return (
    <section aria-label="Needs attention" className="flex flex-col gap-2.5 rounded-lg bg-surface-inverse px-5 py-[18px] text-text-on-inverse">
      <Eyebrow inverse>Needs attention</Eyebrow>
      {rows.length === 0 ? <p className="m-0 text-sm">Nothing set to Review or Not allowed on this computer.</p> : null}
      {rows.map((a) => (
        <div key={`${a.level1}/${a.level2}`} className="flex items-center gap-2.5 border-t border-white/15 pt-2.5 dark:border-dark-blue/15">
          <div className="flex min-w-0 flex-auto flex-col gap-0.5">
            <span className="text-xs">{a.level1}</span>
            <span className="text-sm font-semibold">{a.level2}</span>
          </div>
          <AttentionBadge level={a.attention} />
          <span className="text-[13px] whitespace-nowrap" title={a.titles?.join(", ")}>
            {plural(a.titles?.length ?? 0, "title")}
          </span>
        </div>
      ))}
    </section>
  );
}

export function ComputerDrawer({ row, onOpenChange, onChanged }: { row: ComputerRow | null; onOpenChange: (open: boolean) => void; onChanged?: () => void }) {
  const canEdit = useCanEditContext();
  return (
    <Sheet open={row !== null} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full gap-4 overflow-y-auto bg-surface-page p-6 sm:max-w-[460px]"
        // Focus the panel itself: the first control inside would otherwise get focus and open its popover.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        {row ? <DrawerBody row={row} canEdit={canEdit} onChanged={onChanged} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ row, canEdit, onChanged }: { row: ComputerRow; canEdit: boolean; onChanged?: () => void }) {
  const vulns = (row.vulns as unknown as VulnCounts | null) ?? null;
  const attention = (row.attention as unknown as AttentionCategory[] | null) ?? [];
  const scan = scanState(row);
  const ScanIcon = scan.icon;
  const online = row.online === true ? "online" : row.online === false ? "offline" : null;
  const never = row.coverage_status === "never";

  return (
    <>
      <div className="flex flex-col gap-2 border-b border-border-subtle pr-8 pb-4">
        <SheetTitle className="m-0 font-subtitle text-2xl leading-tight font-normal break-all text-text-strong">{row.hostname}</SheetTitle>
        <SheetDescription className="sr-only">{[row.os_name, row.os_version].filter(Boolean).join(" ")}</SheetDescription>
        <div className="flex flex-wrap gap-1">
          {tagsOf(row, vulns, attention).map((t) => (
            <span key={t.label} title={t.title} className={cn("rounded-[4px] px-1.5 py-[3px] text-[11px] leading-none font-bold tracking-[0.04em]", t.className)}>
              {t.label}
            </span>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span aria-hidden="true" className={cn("inline-flex size-5 flex-none items-center justify-center rounded-full", scan.className)}>
            <ScanIcon className="size-3.5" strokeWidth={2.5} />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="text-[13px] font-semibold text-text-strong">
              {scan.label}
              {online ? ` · ${online} in Sophos Central` : ""}
            </span>
            {scan.sub ? <span className="truncate text-xs text-text-muted" title={scan.sub}>{scan.sub}</span> : null}
          </div>
        </div>
        <Button asChild size="sm">
          <Link to={`/computers/${row.id}`}>Open computer</Link>
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-md border border-border-subtle bg-surface-raised px-4 py-3.5">
        {(
          [
            ["Owner", row.owner],
            ["Department", row.department],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="flex min-w-0 flex-[1_1_140px] flex-col gap-0.5">
            <span className="text-xs text-text-muted">{k}</span>
            <span className={cn("text-sm", v ? "font-semibold text-text-strong" : "text-text-muted italic")}>{v || "Not set"}</span>
          </div>
        ))}
        {canEdit && row.id ? (
          <EditContextButton
            computerId={row.id}
            values={{ owner: row.owner, department: row.department, criticality: row.criticality, scope_tags: row.scope_tags ?? [] }}
            onSaved={() => onChanged?.()}
          />
        ) : null}
      </div>

      {never ? (
        <p className="m-0 rounded-lg border border-border-subtle bg-surface-raised px-5 py-[18px] text-sm text-text-muted">
          No inventory yet. The first successful scan fills hardware, software and attention for this computer.
        </p>
      ) : (
        <>
          {row.id ? <HardwareCard computerId={row.id} /> : null}
          <MiniWidgets row={row} vulns={vulns} />
          <AttentionCard attention={attention} />
        </>
      )}
    </>
  );
}
