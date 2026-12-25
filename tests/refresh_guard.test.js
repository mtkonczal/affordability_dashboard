// Did this refresh LOSE anything? Compares the payloads on disk with the ones
// committed at HEAD.
//
// The other suites check that the payloads agree with each other, so a metric
// that vanishes from all of them at once passes everything. That is what an EIA
// outage used to do to the state electricity bill, and what a Census timeout
// could do to the newest ACS year.
//
// This only has teeth between a refresh and its commit, which is where
// .github/workflows/update-data.yml runs it. On a clean checkout it compares
// identical files and passes.

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { ROOT, loadNational, loadStatesIndex, loadStateMetric } = require('./lib/load');

// Deliberate losses: key exactly as the failure prints it, value = the reason.
// Delete the entry once the refresh that needed it is committed.
//   'national/butter': 'BLS discontinued the series',
//   'rent/WV': 'fell below the 50% ZORI coverage rule',
const ALLOWED = {};

// Sources do trim a little history (EIA dropped 11 of Alaska's 222 months in
// October 2026), so only a larger drop counts as a loss.
const MAX_OBS_DROP = 0.10;

// No try/catch around git: if HEAD can't be read, this must fail, not skip.
function atHead(rel, seed = {}) {
  const src = execFileSync('git', ['show', `HEAD:${rel}`],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const win = Object.assign({}, seed);
  new Function('window', src)(win);
  return win;
}

/** What `after` lost relative to `before`, as a sentence, or null. */
function lossIn(before, after) {
  if (!after || !after.length) return 'disappeared';
  const last = d => d[d.length - 1].date;
  if (last(after) < last(before)) return `latest reading moved back, ${last(before)} to ${last(after)}`;
  if (after[0].date > before[0].date) return `history now starts later, ${before[0].date} to ${after[0].date}`;
  if (after.length < before.length * (1 - MAX_OBS_DROP)) return `observations fell from ${before.length} to ${after.length}`;
  return null;
}

const HINT = 'This refresh would remove published data. If the loss is deliberate ' +
  '(a retired series, a state under the 50% ZORI coverage rule), add its key to ' +
  'ALLOWED in tests/refresh_guard.test.js with a reason. Otherwise a source ' +
  'returned incomplete data: re-run the refresh.';

test('guard: lossIn catches each kind of loss and tolerates normal change', () => {
  const run = (from, n) => Array.from({ length: n }, (_, i) => ({ date: `${from + i}-01-01`, value: i }));
  const before = run(2000, 20);
  assert.equal(lossIn(before, run(2000, 20)), null);
  assert.equal(lossIn(before, run(2000, 21)), null, 'a new reading is fine');
  assert.equal(lossIn(before, before.filter((_, i) => i !== 5)), null, 'one missing reading in 20 is fine');
  assert.equal(lossIn(before, undefined), 'disappeared');
  assert.equal(lossIn(before, []), 'disappeared');
  assert.match(lossIn(before, run(2000, 19)), /moved back/);
  assert.match(lossIn(before, run(2001, 19)), /starts later/);
  assert.match(lossIn(before, before.filter((_, i) => i < 5 || i > 8)), /fell from 20 to 16/);
});

test('guard: no national series lost data since the last commit', () => {
  const before = atHead('data/app_data.js').AFFORDABILITY_DATA;
  const after = loadNational();
  const bad = [];
  for (const [id, s] of Object.entries(before)) {
    const key = `national/${id}`;
    const loss = lossIn(s.data, after[id] && after[id].data);
    if (loss && !(key in ALLOWED)) bad.push(`${key}: ${loss}`);
  }
  assert.deepEqual(bad, [], HINT);
});

test('guard: no state metric lost data since the last commit', () => {
  // Read the catalog, not just the files: a dropped metric leaves its old
  // payload file behind on disk.
  const listed = new Set(loadStatesIndex().metrics.map(m => m.id));
  const bad = [];
  for (const { id } of atHead('data/states_index.js').AFFORDABILITY_STATES.metrics) {
    if (!listed.has(id)) {
      if (!(id in ALLOWED)) bad.push(`${id}: disappeared`);
      continue;
    }
    const before = atHead(`data/state_metrics/${id}.js`, { STATE_METRIC: {} }).STATE_METRIC[id].states;
    const after = loadStateMetric(id).states;
    for (const [code, s] of Object.entries(before)) {
      const key = `${id}/${code}`;
      const loss = lossIn(s.data, after[code] && after[code].data);
      if (loss && !(key in ALLOWED)) bad.push(`${key}: ${loss}`);
    }
  }
  assert.deepEqual(bad, [], HINT);
});
