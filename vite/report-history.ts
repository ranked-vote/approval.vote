import { execFileSync } from "node:child_process";
import type { Plugin } from "vite";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Revision = { commit: string; date: string };
type ReportHistory = { added: Revision; updated: Revision };
type Value = string | number | null;
type Row = Record<string, Value> & { id: number };

type Snapshot = {
  prepare(sql: string): { all(): unknown[] };
  close(): void;
};

type HistoryOptions = {
  databasePaths: string[];
  legacyReportsPath?: string;
  openSnapshot(path: string): Snapshot;
};

function revision(line: string): Revision {
  const [commit, date] = line.slice(1).split(" ");
  return { commit, date };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
  });
}

function rowContent(row: Row, foreignKey?: string) {
  return Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
    if (key === "id" || key === foreignKey || value === null) return [];
    if (typeof value === "string" && /^[\[{]/.test(value)) {
      try {
        return [[key, JSON.parse(value)]];
      } catch {
        // Text fields can also start with brackets.
      }
    }
    return [[key, value]];
  }));
}

function snapshot(db: Snapshot): Map<string, string> {
  const tables = new Set((db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table'",
  ).all() as { name: string }[]).map(({ name }) => name));
  const reports = new Map<string, string>();
  if (!tables.has("reports")) return reports;

  const byParent = (table: string, foreignKey: "report_id" | "round_id") => {
    const groups = new Map<Value, Row[]>();
    if (tables.has(table)) {
      for (const row of db.prepare(`SELECT * FROM ${table}`).all() as Row[]) {
        const key = row[foreignKey];
        const rows = groups.get(key) ?? [];
        rows.push(row);
        groups.set(key, rows);
      }
    }
    return (parentId: number) => groups.get(parentId) ?? [];
  };

  const candidates = byParent("candidates", "report_id");
  const coApprovals = byParent("co_approvals", "report_id");
  const votingPatterns = byParent("voting_patterns", "report_id");
  const rounds = byParent("rounds", "report_id");
  const allocations = byParent("allocations", "round_id");
  const transfers = byParent("transfers", "round_id");
  const ordered = (rows: Row[], foreignKey: string) =>
    rows.map((row) => stableJson(rowContent(row, foreignKey))).sort();

  for (const report of db.prepare("SELECT * FROM reports").all() as Row[]) {
    const path = report.path ?? `${report.jurisdictionPath}/${report.electionPath}`;
    const content = stableJson({
      report: rowContent(report),
      candidates: ordered(candidates(report.id), "report_id"),
      coApprovals: ordered(coApprovals(report.id), "report_id"),
      votingPatterns: ordered(votingPatterns(report.id), "report_id"),
      rounds: rounds(report.id).map((round) => stableJson({
        round: rowContent(round, "report_id"),
        allocations: ordered(allocations(round.id), "round_id"),
        transfers: ordered(transfers(round.id), "round_id"),
      })).sort(),
    });
    reports.set(`${path}/${report.office}`, createHash("sha256").update(content).digest("hex"));
  }
  return reports;
}

export function reportHistory({ databasePaths, legacyReportsPath, openSnapshot }: HistoryOptions, cwd = process.cwd()) {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, maxBuffer: 128 * 1024 * 1024 });
  const revisions = (paths: string[], extraArgs: string[]) => git(
    "log", "--first-parent", "--diff-merges=first-parent", "--reverse",
    "--format=@%H %cs", ...extraArgs, "HEAD", "--", ...paths,
  ).toString().trim();

  const history = new Map<string, ReportHistory>();
  // Shallow history cannot establish the first appearance of a report.
  if (git("rev-parse", "--is-shallow-repository").toString().trim() === "true") {
    console.warn("Report history requires a full Git checkout. Omitting commit dates.");
    return history;
  }

  // Older report JSON predates the SQLite history in some repositories.
  const legacyAdded = new Map<string, Revision>();
  if (legacyReportsPath) {
    let current: Revision | undefined;
    for (const line of revisions([legacyReportsPath], ["--name-only", "--diff-filter=A", "--no-renames"]).split("\n")) {
      if (line.startsWith("@")) current = revision(line);
      if (current && line.endsWith("/report.json")) {
        const key = line.slice(legacyReportsPath.length + 1, -"/report.json".length).toLowerCase();
        if (!legacyAdded.has(key)) legacyAdded.set(key, current);
      }
    }
  }

  const directory = mkdtempSync(join(tmpdir(), "report-history-"));
  const snapshotPath = join(directory, "snapshot.sqlite3");
  try {
    let previous = new Map<string, string>();
    for (const line of revisions(databasePaths, ["--no-patch"]).split("\n").filter(Boolean)) {
      const current = revision(line);
      const paths = git("ls-tree", "--name-only", current.commit, "--", ...databasePaths).toString().trim().split("\n");
      const path = databasePaths.find((candidate) => paths.includes(candidate));
      let reports = new Map<string, string>();
      if (path) {
        writeFileSync(snapshotPath, git("show", `${current.commit}:${path}`));
        const db = openSnapshot(snapshotPath);
        try {
          reports = snapshot(db);
        } finally {
          db.close();
        }
      }

      for (const [key, content] of reports) {
        if (previous.get(key) !== content) {
          history.set(key, {
            added: history.get(key)?.added ?? legacyAdded.get(key.toLowerCase()) ?? current,
            updated: current,
          });
        }
      }
      previous = reports;
    }
    return new Map([...history].filter(([key]) => previous.has(key)));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

export function reportHistoryPlugin(options: HistoryOptions): Plugin {
  const moduleId = "virtual:report-history";
  const resolvedId = `\0${moduleId}`;
  let source: string | undefined;

  return {
    name: "report-history",
    resolveId(id) {
      if (id === moduleId) return resolvedId;
    },
    load(id) {
      if (id !== resolvedId) return;
      source ??= `export default ${JSON.stringify(Object.fromEntries(reportHistory(options)))};`;
      return source;
    },
  };
}
