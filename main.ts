// Token Launch Radar — entry point (Node 22, standard library only).
//
// Reads the sealed snapshot (--input <file|dir>, default /input/snapshot.json), scores
// every pre-token protocol with lib/model.ts, and writes to the output directory
// (MAKEFUN_OUTPUT_DIR, or --output, default /output):
//   board.json    the ranked board the gate checks
//   data.js       the same board as a script the dashboard reads
//   dashboard/    this repository's static page, copied across
//   screenshots/  this repository's three screenshots, copied across
//   dossier.json  buildDossier's summary of the two folders above, written last
// The program is deterministic: no clock, no randomness, fixed tie-breaks, so two runs
// write identical bytes.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const root = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_TEXT_CAP = 65_536;

function flag(name: string, fallback: string): string {
  const args = process.argv.slice(2);
  const at = args.indexOf(`--${name}`);
  if (at >= 0 && args[at + 1] !== undefined) return args[at + 1]!;
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputPath = flag('input', '/input');
const snapshotFile = inputPath.endsWith('.json') ? inputPath : join(inputPath, 'snapshot.json');
if (!existsSync(snapshotFile)) {
  process.stderr.write(`radar: no snapshot at ${snapshotFile} (pass --input <snapshot.json|dir>)\n`);
  process.exit(2);
}
const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(snapshotFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`radar: refusing to hand in this board: ${issue}\n`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outDir, 'data.js'), dataScript(radar));

function copyFolder(from: string, to: string): string[] {
  mkdirSync(to, { recursive: true });
  const names: string[] = [];
  if (!existsSync(from)) return names;
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    names.push(name);
  }
  return names;
}

const pageFiles = copyFolder(join(root, 'dashboard'), join(outDir, 'dashboard'));
const shots = copyFolder(join(root, 'screenshots'), join(outDir, 'screenshots'));
if (shots.length < 3 || shots.length > 4) {
  process.stderr.write(`radar: screenshots/ holds ${shots.length} images; the gate wants 3 or 4\n`);
  process.exit(1);
}

const dossier = buildDossier(outDir, {
  text_max_bytes: DOSSIER_TEXT_CAP,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
writeFileSync(join(outDir, 'dossier.json'), dossier);

process.stdout.write(
  `radar: ${snapshot.protocols.length} protocols read, ${board.length} ranked (${radar.early_size} beyond the watchlist), ` +
    `${pageFiles.length} dashboard files, ${shots.length} screenshots, dossier ${dossier.length} bytes\n`,
);
