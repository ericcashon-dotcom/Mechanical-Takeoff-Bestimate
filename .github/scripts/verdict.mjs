// Last step of a job: sums up what ci-step.sh recorded and fails the job if anything failed
// or if a step that was supposed to run left no record.
//
//   node .github/scripts/verdict.mjs <expected-step-id> [<expected-step-id> ...]
//
// Reads  $PT_RESULTS_DIR/steps.tsv   (written by ci-step.sh)
// Writes $PT_RESULTS_DIR/steps.json and $PT_RESULTS_DIR/summary.md, and adds the table to
// the job summary page.
//
// Why the list of expected steps: a step that was skipped shows a green tick in the GitHub
// user interface. Here a step that left no record is reported as "DID NOT RUN" and counts
// as a failure, so a green job means every listed step really ran and exited 0.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.PT_RESULTS_DIR;
if (!dir) {
  console.error('PT_RESULTS_DIR is not set');
  process.exit(2);
}
const expected = process.argv.slice(2);
const tsv = path.join(dir, 'steps.tsv');
const rows = fs.existsSync(tsv)
  ? fs
      .readFileSync(tsv, 'utf8')
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const [id, code, seconds, startedAt, ...command] = line.replace(/\r$/, '').split('\t');
        return { id, exitCode: Number(code), seconds: Number(seconds), startedAt, command: command.join(' ') };
      })
  : [];

const byId = new Map(rows.map((r) => [r.id, r]));
const missing = expected.filter((id) => !byId.has(id));
const failed = rows.filter((r) => r.exitCode !== 0);
const totalSeconds = Math.round(rows.reduce((sum, r) => sum + r.seconds, 0) * 10) / 10;

const table = ['| Step | Result | Seconds | Command |', '|---|---|---:|---|'];
for (const r of rows) table.push(`| ${r.id} | ${r.exitCode === 0 ? 'ok' : `**FAILED (exit code ${r.exitCode})**`} | ${r.seconds.toFixed(1)} | \`${r.command.replaceAll('|', '\\|').slice(0, 110)}\` |`);
for (const id of missing) table.push(`| ${id} | **DID NOT RUN** | | |`);
const verdict =
  failed.length === 0 && missing.length === 0
    ? `All ${rows.length} recorded steps exited 0 (${totalSeconds} s in total).`
    : `${failed.length} step(s) failed${failed.length ? ` (${failed.map((r) => r.id).join(', ')})` : ''}; ${missing.length} expected step(s) did not run${missing.length ? ` (${missing.join(', ')})` : ''}.`;

const job = process.env.GITHUB_JOB ?? 'local';
const markdown = `### ${job}: ${verdict}\n\n${table.join('\n')}\n`;
console.log(markdown);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'summary.md'), markdown);
fs.writeFileSync(
  path.join(dir, 'steps.json'),
  `${JSON.stringify({ job, runId: process.env.GITHUB_RUN_ID ?? null, sha: process.env.GITHUB_SHA ?? null, verdict, totalSeconds, failed: failed.map((r) => r.id), didNotRun: missing, steps: rows }, null, 2)}\n`,
);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
process.exit(failed.length === 0 && missing.length === 0 ? 0 : 1);
