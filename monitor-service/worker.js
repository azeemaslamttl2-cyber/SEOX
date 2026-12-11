// Pulls new monitoring results from Uptime Kuma on the configured interval, apart from the web application.
// Start with: node monitor-service/worker.js
import * as mysql from '../functions/_lib/mysql.js';
import { recordHeartbeat } from '../functions/_lib/rate-limit.js';
import * as store from '../functions/_lib/monitor-store.js';
import { runSync } from '../functions/_lib/monitor-sync.js';
import { loadEnv } from './env.js';

loadEnv();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const BEAT_MS = 60_000;
let stopping = false;
let lastBeat = 0;
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { stopping = true; });

mysql.getPool(process.env);
console.log('Monitor worker started.');
while (!stopping) {
  let wait = 60;
  const started = Date.now();
  try {
    const result = await runSync({ env: process.env });
    wait = (await store.getSettings()).syncSeconds;
    if (result.error) console.error('Monitor sync:', result.error);
    if (Date.now() - lastBeat >= BEAT_MS) {
      lastBeat = Date.now();
      await recordHeartbeat('monitoring', { status: result.error ? 'error' : 'ok', message: result.error || '', durationMs: Date.now() - started });
    }
  } catch (error) {
    console.error('Monitor worker:', error?.message || error);
  }
  for (let waited = 0; waited < wait && !stopping; waited += 1) await sleep(1000);
}
process.exit(0);
