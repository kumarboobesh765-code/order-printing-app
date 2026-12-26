/* eslint-env node */
// CI dependency-audit report (non-failing by design).
//
// Usage: npm audit --omit=dev --json > audit.json || true
//        node scripts/audit-report.mjs audit.json
//
// Lists every high/critical production advisory in the log and the
// GitHub job summary so a human can decide; always exits 0 — an
// advisory alone must not block a merge, and a broken audit run
// must not mask the real checks. Anything unexpected is reported
// as a warning, never hidden.
import { appendFileSync, readFileSync } from "node:fs";

const file = process.argv[2] ?? "audit.json";
const lines = [];
const log = (line = "") => {
  lines.push(line);
  console.log(line);
};

let report = null;
try {
  report = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  log(`::warning::npm audit report unreadable (${file}): ${error.message}`);
}

if (report) {
  const vulnerabilities = report.vulnerabilities ?? {};
  const counts = report.metadata?.vulnerabilities ?? {};
  const severe = Object.values(vulnerabilities).filter(
    (v) => v && (v.severity === "high" || v.severity === "critical"),
  );
  log(
    `npm audit (production deps): ${counts.total ?? 0} total ` +
      `(critical ${counts.critical ?? 0}, high ${counts.high ?? 0}, ` +
      `moderate ${counts.moderate ?? 0}, low ${counts.low ?? 0})`,
  );
  if (severe.length === 0) {
    log("No high/critical production advisories.");
  } else {
    log(`High/critical production advisories (${severe.length}):`);
    for (const v of severe.sort((a, b) =>
      a.severity === b.severity
        ? String(a.name).localeCompare(String(b.name))
        : a.severity === "critical"
          ? -1
          : 1,
    )) {
      const via = (Array.isArray(v.via) ? v.via : [])
        .map((entry) =>
          typeof entry === "string"
            ? entry
            : `${entry.title ?? entry.name ?? "advisory"}${entry.url ? ` (${entry.url})` : ""}`,
        )
        .join("; ");
      const fix =
        v.fixAvailable === true
          ? "fix available"
          : v.fixAvailable && typeof v.fixAvailable === "object"
            ? `fix: ${v.fixAvailable.name}@${v.fixAvailable.version}` +
              (v.fixAvailable.isSemVerMajor ? " (major)" : "")
            : "no fix available";
      log(`- [${v.severity}] ${v.name} (${v.range ?? "?"}) — ${via || "see npm audit"}; ${fix}`);
    }
    log(
      "::warning::High/critical production advisories listed above " +
        "(report-only step; review before release).",
    );
  }
}

if (process.env.GITHUB_STEP_SUMMARY) {
  try {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `## Dependency audit (report only)\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`,
    );
  } catch {
    // Summary is best-effort; the log above already has the report.
  }
}
process.exit(0);
