// Runs apps-script/Code.gs against the in-memory stand-ins in mock.js. Sample data is invented.
const assert = require('assert');
const { makeEnv } = require('./mock');
let passed = 0;
function test(name, fn) { fn(); passed++; console.log('ok  ' + name); }
const STATE = [['Setting', 'Value', 'Note'], ['Lane A current outcome', '4.1.1'], ['Lane A step', '1'], ['Lane B current outcome', '2.1.1'], ['Lane B step', '1'],
  ['Active lane', 'A'], ['Lessons in a row', '0'], ['Last session date', ''], ['Total outcomes', 365]];
function q(id, seq, use, ans) { return [id, String(seq), use, use + ' ' + id + ' ' + seq, 'opt a', 'opt b', 'opt c', ans || '', 'why', 's01', 'wa', 'wb', 'wc']; }
function fresh() {
  const env = makeEnv({ now: new Date('2026-11-25T02:00:00Z') }); // 10:00 in the test zone (UTC+8)
  env.seed('Lesson State', STATE);
  env.seed('Lesson Packs', [['ID', 'Seq', 'Use', 'Text', 'A', 'B', 'C', 'Answer', 'Why', 'Source'], q('4.1.1', 0, 'teach'), q('4.1.1', 1, 'lesson', 'b'), q('4.10.2', 0, 'teach')]);
  env.seed('Lesson Progress', [['ID', 'Topic', 'Outcome (short)', 'Status', 'Step', 'Learned on', 'Reviews correct', 'Next review', 'Misses', 'Notes'],
    ['4.1.1', 'FSA', 'Framework', 'Learned', '6', new Date('2026-11-12T16:00:00Z'), 1, new Date('2026-11-28T16:00:00Z'), 1, 'old note']]);
  env.seed('Lesson Log', [['Date', 'ID', 'Kind', 'Result', 'Lane', 'Note'], [new Date('2026-11-12T16:00:00Z'), '4.1.1', 'lesson', 'correct', 'A', '']]);
  env.seed('Lesson Quizzes', [['Module ID', 'Topic', 'Module', 'Bank questions', 'Status', 'Last score %', 'Correct', 'Attempted on', 'Notes'], ['4.1', 'FSA', 'Module 1', 29, 'Ready', '', '', '', 'n']]);
  env.seed('Lesson Cheat Sheet', [['ID', 'Group', 'Item', 'What to remember', 'Source'], ['4.1.1', 'Phases', 'Order', 'six phases', 's02']]);
  env.ctx.setup();
  return env;
}
const ev = (eid, extra) => Object.assign({ eid, date: '2026-11-25', id: '4.1.1', kind: 'review', result: 'correct', lane: 'A', picked: 'B' }, extra);

test('setup adds the new headers without touching existing ones, and makes a key', () => {
  const env = fresh();
  assert.strictEqual(env.rows('Lesson Packs')[0][10], 'Why A');
  assert.strictEqual(env.rows('Lesson Progress')[0][10], 'Updated');
  assert.strictEqual(env.rows('Lesson Log')[0][6], 'Event ID');
  assert.strictEqual(env.rows('Lesson Packs')[0][3], 'Text');
  assert.ok(env.state.props.KEY.length >= 32);
  assert.strictEqual(env.state.sheets['Lesson State'].rows[27][0], 'State updated');
});

test('a wrong key is refused', () => {
  const env = fresh();
  const r = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'nope', action: 'pull' }) } }).text);
  assert.strictEqual(r.ok, false); assert.strictEqual(r.auth, true);
});

test('pull returns packs once, then only when they change; dates and IDs read as text', () => {
  const env = fresh();
  let r = env.post({ action: 'pull', device: 'iPhone' });
  assert.ok(r.ok);
  assert.match(String(r.data.state.lastSync), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d iPhone$/, 'a pull stamps App last sync');
  assert.strictEqual(r.data.packs.length, 3);
  assert.strictEqual(r.data.packs[1][7], 'B');
  assert.strictEqual(r.data.packs[2][0], '4.10.2');
  assert.strictEqual(r.data.progress[0].learnedOn, '2026-11-13');
  assert.strictEqual(r.data.progress[0].nextReview, '2026-11-29');
  assert.strictEqual(r.data.log[0][0], '2026-11-13');
  assert.strictEqual(r.data.state.laneA, '4.1.1');
  assert.strictEqual(r.data.today, '2026-11-25');
  const h = r.data.packsHash;
  r = env.post({ action: 'pull', packsHash: h });
  assert.strictEqual(r.data.packs, undefined);
  env.append('Lesson Packs', q('4.1.2', 0, 'teach'));
  r = env.post({ action: 'pull', packsHash: h });
  assert.strictEqual(r.data.packs.length, 4);
});

test('events are appended once each, as real dates with text IDs, and junk is dropped', () => {
  const env = fresh();
  let r = env.post({ action: 'push', device: 'iPhone', events: [ev('e1aaaaaa'), ev('e2aaaaaa', { result: 'wrong', picked: 'C' }), { eid: 'x', id: '=1+1' }] });
  assert.strictEqual(r.data.merged.events, 2);
  r = env.post({ action: 'push', events: [ev('e1aaaaaa'), ev('e3aaaaaa', { id: '4.10.2', kind: 'lesson' })] });
  assert.strictEqual(r.data.merged.events, 1);
  const log = env.rows('Lesson Log');
  assert.strictEqual(log.length, 5);
  assert.ok(log[1][0] instanceof Object && log[4][0] instanceof Object);
  assert.strictEqual(log[4][1], '4.10.2');
  assert.strictEqual(log[3][7], 'C'); assert.strictEqual(log[3][3], 'wrong');
  assert.ok(/^2026-11-25 10:00:00$/.test(env.state.sheets['Lesson State'].rows[28][1]));
});

test('progress: newer write wins, notes are kept, new packs get a row', () => {
  const env = fresh();
  const p = { id: '4.1.1', topic: 'FSA', outcome: 'Framework', status: 'Mastered', step: '6', learnedOn: '2026-11-13', rc: '3', nextReview: '', misses: '1', updated: '2026-11-25 09:00:00' };
  let r = env.post({ action: 'push', progress: [p, Object.assign({}, p, { id: '4.1.2', status: 'In progress', step: '3', rc: '0', updated: '2026-11-25 09:01:00' })] });
  assert.strictEqual(r.data.merged.progress, 2);
  let rows = env.rows('Lesson Progress');
  assert.strictEqual(rows[1][3], 'Mastered'); assert.strictEqual(rows[1][9], 'old note'); assert.strictEqual(rows[1][7], '');
  assert.strictEqual(rows[2][0], '4.1.2'); assert.strictEqual(rows[2][3], 'In progress');
  r = env.post({ action: 'push', progress: [Object.assign({}, p, { status: 'Learned', updated: '2026-11-24 09:00:00' })] });
  assert.strictEqual(r.data.merged.progress, 0);
  assert.strictEqual(env.rows('Lesson Progress')[1][3], 'Mastered');
  assert.strictEqual(r.data.progress[0].status, 'Mastered');
  r = env.post({ action: 'push', progress: [Object.assign({}, p, { status: 'Bogus', updated: '2026-11-26 09:00:00' })] });
  assert.strictEqual(r.data.merged.progress, 0);
});

test('flags append FIX notes', () => {
  const env = fresh();
  env.post({ action: 'push', notes: [{ id: '4.1.1', text: 'Seq 3: two options defensible' }, { id: '4.1.9', text: '=evil' }] });
  const rows = env.rows('Lesson Progress');
  assert.strictEqual(rows[1][9], 'old note | FIX: Seq 3: two options defensible');
  assert.strictEqual(rows[2][0], '4.1.9');
  assert.strictEqual(rows[2][9], 'FIX: =evil');
});

test('state: newer write wins and formula rows are never written', () => {
  const env = fresh();
  const st = { laneA: '4.1.2', stepA: '1', laneB: '2.1.1', stepB: '1', active: 'A', inRow: '3', lastDate: '2026-11-25', minutes: '11.5', updated: '2026-11-25 09:30:00' };
  let r = env.post({ action: 'push', state: st });
  assert.strictEqual(r.data.merged.state, true);
  assert.strictEqual(r.data.state.laneA, '4.1.2');
  assert.strictEqual(env.state.sheets['Lesson State'].rows[8][1], 365);
  assert.strictEqual(env.state.sheets['Lesson State'].rows[19][1], 11.5);
  assert.strictEqual(r.data.state.lastDate, '2026-11-25');
  r = env.post({ action: 'push', state: Object.assign({}, st, { laneA: '4.1.1', updated: '2026-11-25 09:00:00' }) });
  assert.strictEqual(r.data.merged.state, false);
  assert.strictEqual(r.data.state.laneA, '4.1.2');
});

test('quizzes: only listed modules, newer write wins', () => {
  const env = fresh();
  let r = env.post({ action: 'push', quizzes: [{ module: '4.1', status: 'Cleared', score: '79', correct: '23', attempted: '2026-11-25', updated: '2026-11-25 09:40:00' }, { module: '4.9', status: 'Ready', updated: '2026-11-25 09:40:00' }] });
  assert.strictEqual(r.data.merged.quizzes, 1);
  const row = env.rows('Lesson Quizzes')[1];
  assert.deepStrictEqual([row[4], row[5], row[6], row[8]], ['Cleared', 79, 23, 'n']);
  assert.ok(row[7] instanceof Object);
  assert.strictEqual(r.data.quizzes[0].attempted, '2026-11-25');
});

console.log(passed + ' passed');
