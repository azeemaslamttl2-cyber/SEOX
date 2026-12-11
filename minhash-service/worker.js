// Runs queued similarity scans one at a time, apart from the web application. Start with: node minhash-service/worker.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as mysql from '../functions/_lib/mysql.js';
import { recordHeartbeat } from '../functions/_lib/rate-limit.js';
import { tuneOutboundNetworking } from '../functions/_lib/google-fetch.js';
import * as store from '../functions/_lib/minhash-store.js';
import { runScan } from '../functions/_lib/minhash-run.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const name of ['.env.local', '.env']) {
  const file = path.join(root, name);
  if (!fs.existsSync(file)) continue;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const IDLE_POLL_MS = 10_000;
const BEAT_MS = 60_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastBeat = 0;
async function beat() {
  if (Date.now() - lastBeat < BEAT_MS) return;
  lastBeat = Date.now();
  await recordHeartbeat('minhash').catch((error) => console.error('Heartbeat failed:', error.message));
}

mysql.getPool(process.env);
await tuneOutboundNetworking();

let stopping = false;
async function stop() {
  stopping = true;
  await mysql.getPool().end().catch(() => {});
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

await store.recoverJobs(store.defaultDb);
console.log('Similarity worker started.');

while (!stopping) {
  try {
    await beat();
    const job = await store.claimJob(store.defaultDb);
    if (!job) { await sleep(IDLE_POLL_MS); continue; }
    const started = Date.now();
    // A long comparison step must not make the worker look stopped.
    const keepAlive = setInterval(beat, BEAT_MS);
    const result = await runScan(job, { beat }).finally(() => clearInterval(keepAlive));
    console.log(`Scan ${job.id} ${result.status} in ${Date.now() - started}ms (${job.processed} pages).`);
  } catch (error) {
    console.error('Similarity worker error:', error?.message || error);
    await sleep(IDLE_POLL_MS);
  }
}
