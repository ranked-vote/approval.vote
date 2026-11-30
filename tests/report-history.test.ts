import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reportHistory } from "../vite/report-history";

test("tracks individual report changes across legacy files, corrections, and database rebuilds", () => {
  const cwd = mkdtempSync(join(tmpdir(), "report-history-test-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = (date: string, message: string) => {
    git("add", "-A");
    execFileSync("git", ["commit", "-qm", message], {
      cwd,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    });
    return { date: date.slice(0, 10), commit: git("rev-parse", "HEAD") };
  };
  const election = "us/example/2020/01";
  const databasePath = join(cwd, "data.db");
  const update = (sql: string) => {
    const db = new Database(databasePath);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
  };

  try {
    git("init", "-q");
    git("config", "user.name", "Report History Test");
    git("config", "user.email", "history-test@example.invalid");
    const legacy = join(cwd, "legacy", election, "Mayor");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "report.json"), "{}");
    const documented = commit("2020-01-10T12:00:00Z", "Publish mayor report");

    update(`
      CREATE TABLE reports (id INTEGER PRIMARY KEY, path TEXT, office TEXT);
      CREATE TABLE candidates (id INTEGER PRIMARY KEY, report_id INTEGER, name TEXT, votes INTEGER);
      CREATE TABLE rounds (id INTEGER PRIMARY KEY, report_id INTEGER, round_number INTEGER);
      CREATE TABLE transfers (id INTEGER PRIMARY KEY, round_id INTEGER, votes INTEGER);
      INSERT INTO reports VALUES (1, '${election}', 'mayor'), (2, '${election}', 'council');
      INSERT INTO candidates VALUES (10, 1, 'Candidate A', 20), (20, 2, 'Candidate B', 10);
      INSERT INTO rounds VALUES (10, 2, 1);
      INSERT INTO transfers VALUES (10, 10, 4);
    `);
    const imported = commit("2020-01-11T12:00:00Z", "Publish database");
    update("UPDATE candidates SET votes = 30 WHERE report_id = 1");
    const corrected = commit("2020-01-12T12:00:00Z", "Correct mayor vote count");
    update("UPDATE transfers SET votes = 5 WHERE round_id = 10");
    const transferred = commit("2020-01-13T12:00:00Z", "Correct council transfer");
    update(`
      UPDATE reports SET id = id + 100;
      UPDATE candidates SET id = id + 100, report_id = report_id + 100;
      UPDATE rounds SET id = id + 100, report_id = report_id + 100;
      UPDATE transfers SET id = id + 100, round_id = round_id + 100;
      VACUUM;
    `);
    renameSync(databasePath, join(cwd, "data.sqlite3"));
    commit("2020-01-14T12:00:00Z", "Repack and rename database");

    const history = reportHistory({
      databasePaths: ["data.sqlite3", "data.db"],
      legacyReportsPath: "legacy",
      openSnapshot: (path) => new Database(path, { readonly: true }),
    }, cwd);

    expect(Object.fromEntries(history)).toEqual({
      [`${election}/mayor`]: { added: documented, updated: corrected },
      [`${election}/council`]: { added: imported, updated: transferred },
    });
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
