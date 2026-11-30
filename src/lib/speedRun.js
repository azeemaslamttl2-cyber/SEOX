// Speed tests in progress, kept outside the page so leaving it and coming back still shows the loader and
// cannot start the same test twice.

const states = new Map();
const running = new Map();
const listeners = new Set();
const IDLE = Object.freeze({ running: false, error: "", finished: 0 });

export const speedRunState = (key) => states.get(key) || IDLE;

export function subscribeSpeedRuns(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function set(key, patch) {
  states.set(key, { ...speedRunState(key), ...patch });
  listeners.forEach((listener) => listener());
}

/** Starts `task` for this website, or returns the run already going. Never rejects. */
export function startSpeedRun(key, task) {
  if (running.has(key)) return running.get(key);
  set(key, { running: true, error: "" });
  let started;
  try {
    started = Promise.resolve(task());
  } catch (error) {
    started = Promise.reject(error);
  }
  const run = started
    .then(() => "", (error) => error?.message || "Could not test this URL")
    .then((error) => {
      running.delete(key);
      set(key, { running: false, error, finished: speedRunState(key).finished + 1 });
    });
  running.set(key, run);
  return run;
}
