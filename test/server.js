// Serves the app and a stand-in for the sheet script (apps-script/Code.gs on in-memory sheets) for test/e2e.py.
// All sample content is invented.
const http = require('http'), fs = require('fs'), path = require('path');
const { makeEnv } = require('./mock');
const root = path.join(__dirname, '..');
const env = makeEnv({ now: new Date() });
env.setNow(new Date().toISOString());
const T = '2026-11-25';
function q(id, seq, use, ans, w) { return [id, String(seq), use, use === 'teach' ? 'Sample ' + id + ': invented subject ' + id + '\n\n- Point one about ' + id + '.\n- Point two, with **bold**.' : 'Sample question ' + seq + ' on ' + id + '?', use === 'teach' ? 'final' : 'Option A text', use === 'teach' ? '' : 'Option B text', use === 'teach' ? '' : 'Option C text', ans || '', use === 'teach' ? '' : 'Why ' + ans + ' is right for ' + id + ' seq ' + seq + '.', 's0' + seq, w === false ? '' : (use === 'teach' ? '' : (ans === 'A' ? 'Correct: A reason.' : 'Not this: A error.')), w === false ? '' : (use === 'teach' ? '' : (ans === 'B' ? 'Correct: B reason.' : 'Not this: B error.')), w === false ? '' : (use === 'teach' ? '' : (ans === 'C' ? 'Correct: C reason.' : 'Not this: C error.'))]; }
function pack(id, noWhy) { const rows = [q(id, 0, 'teach')]; for (let s = 1; s <= 9; s++) rows.push(q(id, s, s <= 6 ? 'lesson' : 'review', 'ABC'[s % 3], noWhy ? false : undefined)); rows.push([id, '10', 'sheet', 'Keep this: ' + id + '\n\n| Group | Item | What to remember |\n|---|---|---|\n| G | Item ' + id + ' | Fact ' + id + ' |', '', '', '', '', '', 's', '', '', '']); return rows; }
env.seed('Lesson State', [['Setting', 'Value', 'Note'], ['Lane A current outcome', '4.1.2'], ['Lane A step', '1'], ['Lane B current outcome', '2.1.1'], ['Lane B step', '1'], ['Active lane', 'A'], ['Lessons in a row', '2'], ['Last session date', T], ['Total outcomes', 365]]);
env.seed('Lesson Packs', [['ID', 'Seq', 'Use', 'Text', 'A', 'B', 'C', 'Answer', 'Why', 'Source', 'Why A', 'Why B', 'Why C']].concat(pack('4.1.1'), pack('4.1.2'), pack('4.2.1', true), pack('2.1.1'), pack('4.1.0')));
env.seed('Lesson Progress', [['ID', 'Topic', 'Outcome (short)', 'Status', 'Step', 'Learned on', 'Reviews correct', 'Next review', 'Misses', 'Notes', 'Updated'],
  ['4.1.1', 'FSA', 'Invented subject 4.1.1', 'Learned', '6', '2026-11-13', 1, '2026-11-20', 0, 'note', ''],
  ['4.1.0', 'FSA', 'Invented subject 4.1.0', 'Parked', '6', '2026-11-13', 0, '2026-11-21', 3, '', '']]);
env.seed('Lesson Log', [['Date', 'ID', 'Kind', 'Result', 'Lane', 'Note', 'Event ID', 'Picked'], ['2026-11-20', '4.1.1', 'review', 'correct', 'A', '', '', '']]);
env.seed('Lesson Quizzes', [['Module ID', 'Topic', 'Module', 'Bank questions', 'Status', 'Last score %', 'Correct', 'Attempted on', 'Notes', 'Updated'], ['4.1', 'FSA', 'Module 1: Sample', 29, 'Ready', '', '', '', '', ''], ['4.2', 'FSA', 'Module 2: Sample', 35, 'Not started', '', '', '', '', '']]);
env.seed('Lesson Cheat Sheet', [['ID', 'Group', 'Item', 'What to remember', 'Source'], ['4.1.1', 'G', 'Item 4.1.1', 'Fact', 's'], ['4.1.2', 'G', 'Item 4.1.2', 'Fact two', 's']]);
env.ctx.setup();
// Pace and curriculum fixtures, with dates relative to this server's start (sheet time is UTC+8) so the run does not depend on the calendar.
const sheetDay = n => new Date(Date.now() + 8 * 3600000 + n * 86400000).toISOString().slice(0, 10);
const paceSet = { 'Pace on': 'yes', 'Start date': sheetDay(-5), 'Later window finish by': sheetDay(60), 'Earlier window finish by': sheetDay(40), 'Earlier window decide by': sheetDay(20), 'Earlier window booked': 'no',
  'Weight weekday': 2, 'Weight Saturday': 2, 'Weight Sunday': 2, 'Cure days': 2, 'Re-base weekday': 'Mon', 'Done statuses': 'Learned, Mastered' };
const setRows = env.state.sheets['Pace Settings'].rows;
Object.keys(paceSet).forEach(label => { const r = setRows.find(x => x[0] === label); r[1] = paceSet[label]; });
env.set('Curriculum', 2, 2, 300); env.nameRange('CurrPacksLeft', 'Curriculum', 2, 2);
[['Outcomes', 120], ['Modules', 40], ['Topics', 10], ['Packs built', 280], ['Outcomes with packs', 100], ['Packs done', 40], ['Estimate ratio (packs per outcome)', 1.1], ['Packs expected', 340], ['Packs left', 300],
  ['Estimated share of expected', 0.25], ['Edition', 'Sample edition'], ['Unmapped pack IDs', ''], ['Done statuses', 'Learned, Mastered'], ['Unmapped progress IDs', 0]]
  .forEach((r, i) => { env.set('Curriculum', i + 1, 17, r[0]); env.set('Curriculum', i + 1, 18, r[1]); });
const rollHead = ['Level', 'ID', 'Volume', 'Topic', 'Name', '2027 status', '2027 class', 'Outcomes', 'Packs built', 'Packs expected', 'Packs done', 'Packs left', 'Done %', 'Estimated share'];
const rollRows = [rollHead];
'ABCDEFGHIJ'.split('').forEach((L, i) => {
  const n = i + 1;
  rollRows.push(['Topic', 'V' + n, 'Vol ' + n, 'Topic ' + L, 'Topic ' + L, 'Invented note for Topic ' + L, 'Core', 40, 30, 34, 4, 30, 0.12, 0.25]);
  for (let m = 1; m <= 2; m++) rollRows.push(['Module', n + '.' + m, 'Vol ' + n, 'Topic ' + L, 'Module ' + L + m, '', 'Core', 20, 15, 17, 2, 15, 0.12, 0.25]);
  if (n === 4) rollRows.push(['Module', '4.10', 'Vol 4', 'Topic D', 'Module D10', '', 'Core', 5, 4, 5, 0, 5, 0, 0]);
});
env.state.sheets['Curriculum Rollup'] = { name: 'Curriculum Rollup', rows: [], max: 50, frozen: 0 };
env.seed('Curriculum Rollup', rollRows);
fs.writeFileSync(path.join(__dirname, 'key.txt'), env.state.props.KEY);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
http.createServer((req, res) => {
  if (req.method === 'POST' && req.url.startsWith('/exec')) {
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      env.setNow(new Date().toISOString());
      const out = env.ctx.doPost({ postData: { contents: body } });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }); res.end(out.text);
    }); return;
  }
  if (req.url === '/dump') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(env.state.sheets, (k, v) => v)); return; }
  const f = path.join(root, decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(root) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); res.end(fs.readFileSync(f));
}).listen(8099, () => console.log('listening 8099'));
