/** @OnlyCurrentDoc */
/**
 * CFA Review back end. Paste this file into the Apps Script project of the study sheet
 * (the spreadsheet that holds the Lesson tabs).
 *
 * The app keeps a full copy of the lesson packs on the device and runs every lesson offline.
 * When it has signal it calls this script to:
 *   pull  - get the packs (only when they changed), progress, state, quizzes and the log
 *   push  - hand over what was answered offline; the script merges it and returns the result
 *
 * Merge rules
 *   Lesson Log      rows are appended once each, matched by Event ID (column G).
 *   Lesson Progress one row per pack; the newer Updated time (column K) wins. Notes (column J)
 *                   are never overwritten by the app: flags are appended to them.
 *   Lesson Quizzes  one row per module; the newer Updated time (column J) wins.
 *   Lesson State    B2:B8 move together; the newer "State updated" time (B28) wins.
 *                   B20 (measured minutes per lesson) comes from the app's own timing.
 * Formula cells in Lesson State are never written.
 *
 * Notifications (optional)
 *   The owner can turn on reminders on a device. The app hands over that device's push subscription (subscribe), and the script
 *   sends a standard Web Push message (RFC 8030 delivery, RFC 8291 aes128gcm encryption, RFC 8292 VAPID signing) with only
 *   Apps Script services: BigInt P-256 maths, HMAC and SHA-256 from Utilities, and a small AES-GCM written here.
 *   Saved devices are listed in the Notification Devices tab (created by setup or on first use); a device the push service
 *   reports as gone (404 or 410) is removed. Actions: pushkey, subscribe, unsubscribe, pushtest. sendPush_ is the one send entry point.
 *   The push signing key pair lives in the script properties PUSH_PUB and PUSH_PRIV (base64url), is made on first use and is never
 *   returned by any action. PUSH_SUB holds the owner's site address for the VAPID claim.
 *   Randomness: not the built-in pseudo-random generator. rand_ takes HMAC-SHA256, keyed with a salt kept in the script property PUSH_SALT, over eight fresh
 *   UUIDs, the clock and a call counter, and stretches that with a counter for more than 32 bytes. Private scalars outside 1..n-1 are redrawn.
 *
 * Pace ledger (version 1.2.0)
 *   Two plan lines toward two finish-by dates give a daily number; missed sessions wait on a pile for a set number of days and are then folded into the plan;
 *   a streak counts the days the owner studied. Every number is a setting in the Pace Settings tab. The script writes Pace Days, Pace Marks and Pace Now,
 *   on every push sync and from the menu item Update pace; the read-only action pace returns the Pace Now block. Pace Marks holds the decisions already made
 *   (each with the figures it used), so a replay of the whole log gives the same rows. paceCompute_ is a pure function; paceRun_ is the only one that reads or writes sheets.
 *
 * App screens (version 1.3.0)
 *   The read-only action board gives the app what its Today and Progress screens show in one call: the Pace Now block plus today's session count, the pace settings (with the day each
 *   window opens), the done statuses, the Pace Marks (at most 60), and the Curriculum Rollup rows and totals. The app calls it after every sync. With refresh true it first runs the same
 *   ledger run a push does (the only write, and it makes no new tab); without it nothing is written. Each part is read on its own, so a part that fails comes back null with a short
 *   text in notes and never fails the call. Outcome statements, Pace Days rows, weights and cure days are never sent.
 *
 * Reminders (version 1.4.0)
 *   A timer (remindTick, every fifteen minutes, started from the menu) sends the study reminders. The owner sets the sending window, the times and the wording in the Reminder Settings and
 *   Reminder Wording tabs; an optional Reminder Plan tab lets a planning run set a day's times and wording. The decision for each run is a pure function (remindDecide_); the Reminder Log
 *   holds one row per reminder and the day's outcome. A reminder is held while a timed event of the default calendar is under way (read only, titles never read), and nothing is sent once the
 *   minimum is met. Optionally the script talks to Docket's web app (address and key kept in the script properties only): it can start the first ask once the item before the morning
 *   study item is ticked there, and tick the study items there when sessions are logged. Docket's own script is not changed. The Docket call never runs under the lock.
 *
 * No names, links or content live in this file. The key lives in the script properties.
 */
var VERSION_ = '1.4.1';
var MAX_BODY_ = 400000;
var T_ = { state: 'Lesson State', packs: 'Lesson Packs', prog: 'Lesson Progress', log: 'Lesson Log', quiz: 'Lesson Quizzes', cheat: 'Lesson Cheat Sheet', dev: 'Notification Devices' };
var PACK_HEAD_ = ['ID', 'Seq', 'Use', 'Text (teach card or question)', 'A', 'B', 'C', 'Answer', 'Why', 'Source', 'Why A', 'Why B', 'Why C'];
var PROG_HEAD_ = ['ID', 'Topic', 'Outcome (short)', 'Status', 'Step', 'Learned on', 'Reviews correct', 'Next review', 'Misses', 'Notes', 'Updated'];
var LOG_HEAD_ = ['Date', 'ID', 'Kind', 'Result', 'Lane', 'Note', 'Event ID', 'Picked'];
var QUIZ_HEAD_ = ['Module ID', 'Topic', 'Module (name in the Practice tool)', 'Bank questions', 'Status', 'Last score %', 'Correct', 'Attempted on', 'Notes', 'Updated'];
var CHEAT_HEAD_ = ['ID', 'Group', 'Item', 'What to remember', 'Source'];
var DEV_HEAD_ = ['Label', 'Endpoint', 'P256DH', 'Auth', 'Added', 'Last status', 'Last sent'];
var STATE_ROW_ = { laneA: 2, stepA: 3, laneB: 4, stepB: 5, active: 6, inRow: 7, lastDate: 8, minutes: 20, updated: 28, lastSync: 29 };
var STATUSES_ = ['In progress', 'Learned', 'Mastered', 'Parked'];
var QUIZ_STATUSES_ = ['Not started', 'Lessons in progress', 'Ready', 'Cleared', 'Retake'];

/* ---------- small helpers ---------- */

function s_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function tz_() { return Session.getScriptTimeZone() || SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone() || 'UTC'; }
function fmt_(d, pattern) { return Utilities.formatDate(d, tz_(), pattern); }
function nowText_() { return fmt_(new Date(), 'yyyy-MM-dd HH:mm:ss'); }
/** Text that could be read as a formula is stored with a leading space. */
function safe_(v) { v = s_(v); return /^[=+\-@]/.test(v) ? ' ' + v : v; }
function same_(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
/** A date cell reads back as YYYY-MM-DD, whatever Sheets stored. */
function isDate_(v) { return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime()); }
function day_(v) {
  if (isDate_(v)) return fmt_(v, 'yyyy-MM-dd');
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s_(v));
  return m ? m[0] : '';
}
function stamp_(v) { return isDate_(v) ? fmt_(v, 'yyyy-MM-dd HH:mm:ss') : s_(v); }
function isDay_(v) { return /^\d{4}-\d{2}-\d{2}$/.test(s_(v)); }
function isStamp_(v) { return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d{1,4})?)?$/.test(s_(v)); }
function asDate_(ymd) { return Utilities.parseDate(ymd, tz_(), 'yyyy-MM-dd'); }
function id_(v) { return s_(v).replace(/^'/, ''); }
function isId_(v) { return /^\d{1,2}\.\d{1,2}\.\d{1,2}[a-z]?$/.test(s_(v)); }
function isModule_(v) { return /^\d{1,2}\.\d{1,2}$/.test(s_(v)); }

function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  return sh;
}
function rows_(name, width) {
  var sh = sheet_(name), last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, 1, last - 1, width).getValues();
}
/**
 * Writes one row with per-cell formats: 't' text, 'd' date (value YYYY-MM-DD), 'n' number, 's' stamp text, null leave the cell alone.
 * Text formats keep IDs such as 4.10 from turning into numbers; dates stay real dates so the sheet's formulas keep working.
 */
function putRow_(sh, r, values, kinds) {
  for (var i = 0; i < values.length; i++) if (kinds[i] !== null) putCell_(sh.getRange(r, i + 1), values[i], kinds[i]);
}
function putCell_(cell, v, k) {
  if (k === 'd') {
    if (isDay_(v)) { cell.setNumberFormat('yyyy-mm-dd'); cell.setValue(asDate_(s_(v))); } else cell.setValue('');
  } else if (k === 'n') {
    cell.setValue(v === '' || v === null || v === undefined || isNaN(Number(v)) ? '' : Number(v));
  } else {
    cell.setNumberFormat('@'); cell.setValue(safe_(v));
  }
}

/* ---------- set up ---------- */

function ensureHead_(name, head) {
  var sh = sheet_(name);
  if (sh.getMaxColumns && sh.getMaxColumns() < head.length) sh.insertColumnsAfter(sh.getMaxColumns(), head.length - sh.getMaxColumns());
  var cur = sh.getRange(1, 1, 1, head.length).getValues()[0];
  head.forEach(function (h, i) { if (!s_(cur[i])) sh.getRange(1, i + 1).setValue(h); });
}

/** Adds the columns the app needs and makes the connection key. Safe to run again; it never deletes data. */
function setup() {
  ensureHead_(T_.packs, PACK_HEAD_);
  ensureHead_(T_.prog, PROG_HEAD_);
  ensureHead_(T_.log, LOG_HEAD_);
  ensureHead_(T_.quiz, QUIZ_HEAD_);
  devSheet_();
  ensurePaceTabs_();
  ensureRemindTabs_();
  var st = sheet_(T_.state);
  if (!s_(st.getRange(STATE_ROW_.updated, 1).getValue())) st.getRange(STATE_ROW_.updated, 1, 1, 3).setValues([['State updated', '', 'Time of the last write to B2:B8. The newer write wins when the app syncs']]);
  if (!s_(st.getRange(STATE_ROW_.lastSync, 1).getValue())) st.getRange(STATE_ROW_.lastSync, 1, 1, 3).setValues([['App last sync', '', 'Written by the CFA Review sheet script each time a device syncs']]);
  var props = PropertiesService.getScriptProperties(), id = SpreadsheetApp.getActiveSpreadsheet().getId();
  // A copied spreadsheet brings its script properties along; a copy must not answer to the original's key.
  if (props.getProperty('SHEET_ID') && props.getProperty('SHEET_ID') !== id) props.deleteProperty('KEY');
  props.setProperty('SHEET_ID', id);
  if (!props.getProperty('KEY')) props.setProperty('KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  return true;
}

function rotateKey() { PropertiesService.getScriptProperties().setProperty('KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '')); }

function onOpen() {
  SpreadsheetApp.getUi().createMenu('CFA Review')
    .addItem('Set up or repair', 'setupFromMenu')
    .addItem('Show connection code', 'showCode')
    .addItem('Replace connection key', 'rotateFromMenu')
    .addItem('Update pace', 'paceFromMenu')
    .addItem('Reminders: start timer', 'remindStartFromMenu')
    .addItem('Reminders: stop timer', 'remindStopFromMenu')
    .addItem('Reminders: what would go out now', 'remindPreviewFromMenu')
    .addItem('Reminders: link Docket', 'docketLinkFromMenu')
    .addToUi();
}
function setupFromMenu() { setup(); dialog_('Ready', '<p>The tabs have what the app needs. Next: Deploy &gt; New deployment &gt; Web app, then CFA Review &gt; Show connection code.</p>'); }
function rotateFromMenu() { rotateKey(); dialog_('Key replaced', '<p>Every device now needs the new code from Show connection code.</p>'); }
function showCode() {
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!key) { dialog_('Run setup first', '<p>Use CFA Review &gt; Set up or repair.</p>'); return; }
  dialog_('Connection code', '<ol><li>Copy the Web app URL from Deploy &gt; Manage deployments (it ends in <b>/exec</b>).</li>'
    + '<li>Add <b>#</b> and this key right after it:</li></ol>'
    + '<textarea readonly style="width:100%;height:44px" onfocus="this.select()">#' + key + '</textarea>'
    + '<p>Paste the whole thing into the app under Settings. Treat it like a password.</p>');
}
function dialog_(title, html) {
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput('<div style="font:14px/1.5 sans-serif">' + html + '</div>').setWidth(460).setHeight(260), title);
}

/* ---------- reading ---------- */

function packs_() {
  return rows_(T_.packs, PACK_HEAD_.length).filter(function (r) { return isId_(id_(r[0])); }).map(function (r) {
    return [id_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]), s_(r[4]), s_(r[5]), s_(r[6]), s_(r[7]).toUpperCase(), s_(r[8]), s_(r[9]), s_(r[10]), s_(r[11]), s_(r[12])];
  });
}
function cheat_() {
  return rows_(T_.cheat, CHEAT_HEAD_.length).filter(function (r) { return isId_(id_(r[0])); }).map(function (r) { return [id_(r[0]), s_(r[1]), s_(r[2]), s_(r[3]), s_(r[4])]; });
}
function progress_() {
  return rows_(T_.prog, PROG_HEAD_.length).filter(function (r) { return isId_(id_(r[0])); }).map(function (r) {
    return { id: id_(r[0]), topic: s_(r[1]), outcome: s_(r[2]), status: s_(r[3]), step: s_(r[4]), learnedOn: day_(r[5]), rc: s_(r[6]), nextReview: day_(r[7]), misses: s_(r[8]), notes: s_(r[9]), updated: stamp_(r[10]) };
  });
}
function quizzes_() {
  return rows_(T_.quiz, QUIZ_HEAD_.length).filter(function (r) { return isModule_(id_(r[0])); }).map(function (r) {
    return { module: id_(r[0]), topic: s_(r[1]), name: s_(r[2]), bank: s_(r[3]), status: s_(r[4]) || 'Not started', score: s_(r[5]), correct: s_(r[6]), attempted: day_(r[7]), notes: s_(r[8]), updated: stamp_(r[9]) };
  });
}
function log_() {
  return rows_(T_.log, LOG_HEAD_.length).filter(function (r) { return day_(r[0]); }).map(function (r) {
    return [day_(r[0]), id_(r[1]), s_(r[2]), s_(r[3]), s_(r[4]), s_(r[5]), s_(r[6]), s_(r[7])];
  });
}
function state_() {
  var v = sheet_(T_.state).getRange(1, 1, STATE_ROW_.lastSync, 2).getValues();
  function b(row) { var x = v[row - 1][1]; return isDate_(x) ? day_(x) : s_(x); }
  var labels = {};
  v.forEach(function (r) { if (s_(r[0])) labels[s_(r[0])] = isDate_(r[1]) ? day_(r[1]) : s_(r[1]); });
  return {
    laneA: id_(b(STATE_ROW_.laneA)), stepA: b(STATE_ROW_.stepA) || '1', laneB: id_(b(STATE_ROW_.laneB)), stepB: b(STATE_ROW_.stepB) || '1',
    active: b(STATE_ROW_.active) || 'A', inRow: b(STATE_ROW_.inRow), lastDate: b(STATE_ROW_.lastDate), updated: stamp_(v[STATE_ROW_.updated - 1][1]),
    minutes: b(STATE_ROW_.minutes), lastSync: b(STATE_ROW_.lastSync), labels: labels
  };
}
function hash_(obj) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, JSON.stringify(obj), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
function pull_(body) {
  var packs = packs_(), cheat = cheat_(), h = hash_([packs, cheat]);
  var out = { version: VERSION_, tz: tz_(), now: nowText_(), today: fmt_(new Date(), 'yyyy-MM-dd'), packsHash: h, progress: progress_(), state: state_(), quizzes: quizzes_(), log: log_() };
  if (s_(body && body.packsHash) !== h) { out.packs = packs; out.cheat = cheat; }
  return out;
}

/* ---------- merging what a device sends ---------- */

function cleanEvent_(e) {
  if (!e || typeof e !== 'object') return null;
  var eid = s_(e.eid), id = s_(e.id), kind = s_(e.kind), result = s_(e.result);
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(eid) || !isId_(id) || !isDay_(e.date)) return null;
  if (['pretest', 'lesson', 'review'].indexOf(kind) < 0 || ['correct', 'wrong'].indexOf(result) < 0) return null;
  return { eid: eid, date: s_(e.date), id: id, kind: kind, result: result, lane: s_(e.lane) === 'B' ? 'B' : 'A', note: s_(e.note).slice(0, 300), picked: /^[ABC]$/.test(s_(e.picked)) ? s_(e.picked) : '' };
}
function addEvents_(list) {
  var sh = sheet_(T_.log), seen = {}, rows = [];
  log_().forEach(function (r) { if (r[6]) seen[r[6]] = true; });
  (list || []).slice(0, 2000).forEach(function (raw) {
    var e = cleanEvent_(raw);
    if (!e || seen[e.eid]) return;
    seen[e.eid] = true;
    rows.push([asDate_(e.date), e.id, e.kind, e.result, e.lane, safe_(e.note), e.eid, e.picked]);
  });
  if (!rows.length) return 0;
  // One write for the whole batch: the date column stays a real date, the rest is text so IDs such as 4.10 stay as typed.
  var range = sh.getRange(sh.getLastRow() + 1, 1, rows.length, LOG_HEAD_.length);
  range.setNumberFormats(rows.map(function () { return ['yyyy-mm-dd', '@', '@', '@', '@', '@', '@', '@']; }));
  range.setValues(rows);
  return rows.length;
}
function rowIndex_(name, key, test) {
  var sh = sheet_(name), last = sh.getLastRow();
  if (last < 2) return 0;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (id_(ids[i][0]) === key) return i + 2;
  return 0;
}
function mergeProgress_(list) {
  var sh = sheet_(T_.prog), written = 0;
  (list || []).slice(0, 1000).forEach(function (p) {
    if (!p || !isId_(p.id) || STATUSES_.indexOf(s_(p.status)) < 0 || !isStamp_(p.updated)) return;
    var r = rowIndex_(T_.prog, s_(p.id));
    if (r) {
      var cur = stamp_(sh.getRange(r, 11).getValue());
      if (cur && cur >= s_(p.updated)) return; // the sheet already holds a newer write
    } else r = sh.getLastRow() + 1;
    var next = isDay_(p.nextReview) ? s_(p.nextReview) : '', learned = isDay_(p.learnedOn) ? s_(p.learnedOn) : '';
    putRow_(sh, r, [p.id, p.topic, p.outcome, p.status, p.step, learned, p.rc, next, p.misses, '', p.updated],
      ['t', 't', 't', 't', 't', 'd', 'n', 'd', 'n', null, 's']);
    written++;
  });
  return written;
}
function addNotes_(list) {
  var sh = sheet_(T_.prog), added = 0;
  (list || []).slice(0, 200).forEach(function (n) {
    if (!n || !isId_(n.id) || !s_(n.text)) return;
    var r = rowIndex_(T_.prog, s_(n.id));
    if (!r) { r = sh.getLastRow() + 1; putRow_(sh, r, [n.id], ['t']); }
    var cur = s_(sh.getRange(r, 10).getValue()), add = 'FIX: ' + s_(n.text).replace(/^FIX:\s*/i, '').slice(0, 400);
    sh.getRange(r, 10).setNumberFormat('@');
    sh.getRange(r, 10).setValue(safe_(cur ? cur + ' | ' + add : add));
    added++;
  });
  return added;
}
function mergeQuizzes_(list) {
  var sh = sheet_(T_.quiz), written = 0;
  (list || []).slice(0, 200).forEach(function (q) {
    if (!q || !isModule_(q.module) || QUIZ_STATUSES_.indexOf(s_(q.status)) < 0 || !isStamp_(q.updated)) return;
    var r = rowIndex_(T_.quiz, s_(q.module));
    if (!r) return; // modules are listed by hand from the Practice tool; the app never invents one
    var cur = stamp_(sh.getRange(r, 10).getValue());
    if (cur && cur >= s_(q.updated)) return;
    putRow_(sh, r, ['', '', '', '', q.status, q.score, q.correct, isDay_(q.attempted) ? q.attempted : '', null, q.updated],
      [null, null, null, null, 't', 'n', 'n', 'd', null, 's']);
    written++;
  });
  return written;
}
function mergeState_(st) {
  if (!st || !isStamp_(st.updated)) return false;
  var sh = sheet_(T_.state), cur = stamp_(sh.getRange(STATE_ROW_.updated, 2).getValue());
  if (cur && cur >= s_(st.updated)) return false;
  function put(row, v, kind) { putCell_(sh.getRange(row, 2), v, kind); }
  if (isId_(st.laneA)) put(STATE_ROW_.laneA, st.laneA, 't');
  if (/^([1-6]|done)$/.test(s_(st.stepA))) put(STATE_ROW_.stepA, st.stepA, 't');
  if (isId_(st.laneB)) put(STATE_ROW_.laneB, st.laneB, 't');
  if (/^([1-6]|done)$/.test(s_(st.stepB))) put(STATE_ROW_.stepB, st.stepB, 't');
  if (st.active === 'A' || st.active === 'B') put(STATE_ROW_.active, st.active, 't');
  if (/^\d{1,4}$/.test(s_(st.inRow))) put(STATE_ROW_.inRow, st.inRow, 'n');
  if (isDay_(st.lastDate)) put(STATE_ROW_.lastDate, st.lastDate, 'd');
  if (/^\d{1,3}(\.\d)?$/.test(s_(st.minutes))) put(STATE_ROW_.minutes, st.minutes, 'n');
  put(STATE_ROW_.updated, st.updated, 's');
  return true;
}
/** Stamps 'App last sync' on every sync, a pull or a push. */
function markSync_(body) {
  var device = s_(body && body.device).replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 40);
  var cell = sheet_(T_.state).getRange(STATE_ROW_.lastSync, 2);
  cell.setNumberFormat('@'); cell.setValue(nowText_() + (device ? ' ' + device : ''));
}
function push_(body) {
  var res = {
    events: addEvents_(body.events),
    progress: mergeProgress_(body.progress),
    notes: addNotes_(body.notes),
    quizzes: mergeQuizzes_(body.quizzes),
    state: mergeState_(body.state)
  };
  markSync_(body);
  paceAfterSync_();
  var data = pull_(body);
  data.merged = res;
  return data;
}

/* ---------- notifications: bytes ---------- */

// Utilities hands out signed bytes (-128..127); the code below works on unsigned ones (Uint8Array) and converts at the edges.
function ub_(a) { var o = new Uint8Array(a.length); for (var i = 0; i < a.length; i++) o[i] = a[i] & 255; return o; }
function sb_(u) { var o = []; for (var i = 0; i < u.length; i++) o.push(u[i] > 127 ? u[i] - 256 : u[i]); return o; }
function cat_(list) {
  var n = 0, i, j, o, k = 0;
  for (i = 0; i < list.length; i++) n += list[i].length;
  o = new Uint8Array(n);
  for (i = 0; i < list.length; i++) for (j = 0; j < list[i].length; j++) o[k++] = list[i][j] & 255;
  return o;
}
function ascii_(str) { var o = new Uint8Array(str.length); for (var i = 0; i < str.length; i++) o[i] = str.charCodeAt(i) & 127; return o; }
function utf8_(str) { return ub_(Utilities.newBlob(str).getBytes()); }
function b2n_(b) { var v = B0_; for (var i = 0; i < b.length; i++) v = (v << B8_) | BigInt(b[i] & 255); return v; }
function n2b_(v, len) { var o = new Uint8Array(len); for (var i = len - 1; i >= 0; i--) { o[i] = Number(v & B255_); v >>= B8_; } return o; }
function b64u_(bytes) { return Utilities.base64EncodeWebSafe(sb_(bytes)).replace(/=+$/, ''); }
function unb64u_(str) {
  var t = s_(str);
  if (!/^[A-Za-z0-9_-]+={0,2}$/.test(t)) throw new Error('Bad base64');
  t = t.replace(/=+$/, '');
  if (t.length % 4 === 1) throw new Error('Bad base64');
  while (t.length % 4) t += '=';
  return ub_(Utilities.base64DecodeWebSafe(t));
}
function hmac_(key, data) { return ub_(Utilities.computeHmacSha256Signature(sb_(data), sb_(key))); }
function sha256_(data) { return ub_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, sb_(data))); }
/** HKDF-SHA256 (RFC 5869): extract with the salt, then expand with the info text to len bytes. */
function hkdf_(salt, ikm, info, len) {
  var prk = hmac_(salt, ikm), out = [], t = new Uint8Array(0), i = 1, j;
  while (out.length < len) {
    t = hmac_(prk, cat_([t, info, [i++]]));
    for (j = 0; j < t.length; j++) out.push(t[j]);
  }
  return ub_(out.slice(0, len));
}

/* ---------- notifications: randomness ---------- */

var RAND_CALLS_ = 0;
function randSalt_() {
  var props = PropertiesService.getScriptProperties(), salt = props.getProperty('PUSH_SALT');
  if (!salt) {
    salt = '';
    for (var i = 0; i < 4; i++) salt += Utilities.getUuid().replace(/-/g, '');
    props.setProperty('PUSH_SALT', salt);
  }
  return salt;
}
/**
 * n unpredictable bytes (not from the built-in pseudo-random generator). HMAC-SHA256, keyed with the stored salt, over eight fresh UUIDs, the clock and a call counter.
 * Each block of 32 bytes gets its own block counter appended, so asking for more than 32 bytes stretches the same seed.
 */
function rand_(n) {
  var salt = ascii_(randSalt_()), ids = [], i, out = [], c = 0, j, blk;
  for (i = 0; i < 8; i++) ids.push(Utilities.getUuid());
  RAND_CALLS_++;
  var seed = ascii_(ids.join('') + '|' + Date.now() + '|' + RAND_CALLS_);
  while (out.length < n) {
    blk = hmac_(salt, cat_([seed, [c++]]));
    for (j = 0; j < blk.length; j++) out.push(blk[j]);
  }
  return ub_(out.slice(0, n));
}

/* ---------- notifications: P-256 ---------- */

/* BigInt literals (a number followed by n) are rejected by the Apps Script editor's parser, so every value is built with the constructor. */
var B0_ = BigInt(0), B1_ = BigInt(1), B2_ = BigInt(2), B3_ = BigInt(3), B4_ = BigInt(4), B8_ = BigInt(8), B255_ = BigInt(255);
var GCM_R_ = BigInt('0xe1') << BigInt(120);
var P256_P_ = BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff');
var P256_N_ = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');
var P256_B_ = BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b');
var P256_GX_ = BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296');
var P256_GY_ = BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5');
var INF_ = [B1_, B1_, B0_];

function mod_(a, m) { var r = a % m; return r < B0_ ? r + m : r; }
/** Inverse of a modulo m (extended Euclid). m is prime here and a is not 0 mod m. */
function inv_(a, m) {
  var r0 = mod_(a, m), r1 = m, s0 = B1_, s1 = B0_, q, t;
  while (r1 !== B0_) {
    q = r0 / r1;
    t = r0 - q * r1; r0 = r1; r1 = t;
    t = s0 - q * s1; s0 = s1; s1 = t;
  }
  return mod_(s0, m);
}
/** Jacobian doubling for a = -3. */
function jDouble_(p) {
  var M = P256_P_, X = p[0], Y = p[1], Z = p[2];
  if (Z === B0_ || Y === B0_) return INF_;
  var delta = Z * Z % M, gamma = Y * Y % M, beta = X * gamma % M;
  var alpha = B3_ * mod_((X - delta) * (X + delta), M) % M;
  var X3 = mod_(alpha * alpha - B8_ * beta, M);
  var Z3 = mod_((Y + Z) * (Y + Z) - gamma - delta, M);
  var Y3 = mod_(alpha * (B4_ * beta - X3) - B8_ * gamma * gamma, M);
  return [X3, Y3, Z3];
}
function jAdd_(p, q) {
  if (p[2] === B0_) return q;
  if (q[2] === B0_) return p;
  var M = P256_P_, X1 = p[0], Y1 = p[1], Z1 = p[2], X2 = q[0], Y2 = q[1], Z2 = q[2];
  var Z1Z1 = Z1 * Z1 % M, Z2Z2 = Z2 * Z2 % M;
  var U1 = X1 * Z2Z2 % M, U2 = X2 * Z1Z1 % M;
  var S1 = Y1 * Z2 % M * Z2Z2 % M, S2 = Y2 * Z1 % M * Z1Z1 % M;
  if (U1 === U2) return S1 === S2 ? jDouble_(p) : INF_;
  var H = mod_(U2 - U1, M), I = B4_ * H * H % M, J = H * I % M, r = mod_(B2_ * (S2 - S1), M), V = U1 * I % M;
  var X3 = mod_(r * r - J - B2_ * V, M);
  var Y3 = mod_(r * (V - X3) - B2_ * S1 * J, M);
  var Z3 = mod_(((Z1 + Z2) * (Z1 + Z2) - Z1Z1 - Z2Z2) * H, M);
  return [X3, Y3, Z3];
}
/** k times the affine point [x, y]; returns an affine [x, y], or null for the point at infinity. Not constant time, which does not matter here. */
function pMul_(k, pt) {
  var R = INF_, A = [pt[0], pt[1], B1_], bits = k.toString(2), i;
  for (i = 0; i < bits.length; i++) {
    R = jDouble_(R);
    if (bits.charAt(i) === '1') R = jAdd_(R, A);
  }
  if (R[2] === B0_) return null;
  var zi = inv_(R[2], P256_P_), zi2 = zi * zi % P256_P_;
  return [R[0] * zi2 % P256_P_, R[1] * zi2 % P256_P_ * zi % P256_P_];
}
function encodePoint_(pt) { return cat_([[4], n2b_(pt[0], 32), n2b_(pt[1], 32)]); }
/** The 65-byte uncompressed encoding as [x, y], or null unless it is a point on the curve. */
function decodePoint_(b) {
  if (!b || b.length !== 65 || b[0] !== 4) return null;
  var x = b2n_(Array.prototype.slice.call(b, 1, 33)), y = b2n_(Array.prototype.slice.call(b, 33, 65)), M = P256_P_;
  if (x >= M || y >= M) return null;
  if (mod_(y * y, M) !== mod_(x * x * x - B3_ * x + P256_B_, M)) return null;
  return [x, y];
}
function pubFromPriv_(d) { return encodePoint_(pMul_(d, [P256_GX_, P256_GY_])); }
/** ECDH: the shared point's X coordinate, 32 bytes. Refuses a public key that is not on the curve. */
function ecdh_(d, pubBytes) {
  var pt = decodePoint_(pubBytes), r = pt && pMul_(d, pt);
  if (!r) throw new Error('Invalid push keys');
  return n2b_(r[0], 32);
}
/** A fresh private scalar in 1..n-1 (anything outside is redrawn). */
function newScalar_() {
  for (;;) {
    var d = b2n_(rand_(32));
    if (d >= B1_ && d < P256_N_) return d;
  }
}
/** ECDSA P-256 with SHA-256 and the deterministic nonce of RFC 6979. Returns r || s, 64 bytes (the JOSE form). */
function ecdsaSign_(d, msg) {
  var N = P256_N_, z = b2n_(sha256_(msg)), x = n2b_(d, 32), hb = n2b_(z % N, 32);
  var V = new Uint8Array(32).fill(1), K = new Uint8Array(32);
  K = hmac_(K, cat_([V, [0], x, hb])); V = hmac_(K, V);
  K = hmac_(K, cat_([V, [1], x, hb])); V = hmac_(K, V);
  for (;;) {
    V = hmac_(K, V);
    var k = b2n_(V);
    if (k >= B1_ && k < N) {
      var R = pMul_(k, [P256_GX_, P256_GY_]), r = mod_(R[0], N);
      if (r !== B0_) {
        var s = mod_(inv_(k, N) * (z + r * d), N);
        if (s !== B0_) return cat_([n2b_(r, 32), n2b_(s, 32)]);
      }
    }
    K = hmac_(K, cat_([V, [0]])); V = hmac_(K, V);
  }
}

/* ---------- notifications: AES-128-GCM ---------- */

function xtime_(a) { return ((a << 1) ^ ((a & 128) ? 27 : 0)) & 255; }
function rotl8_(v, n) { return ((v << n) | (v >> (8 - n))) & 255; }
/** The AES S-box, worked out from GF(2^8) arithmetic when the script loads (no table to mistype). */
function aesSbox_() {
  var box = [], i, p = 1, q = 1, x;
  for (i = 0; i < 256; i++) box.push(0);
  do {
    p = (p ^ (p << 1) ^ ((p & 128) ? 283 : 0)) & 255;      // p times 3
    q ^= q << 1; q &= 255; q ^= q << 2; q &= 255; q ^= q << 4; q &= 255;
    if (q & 128) q ^= 9;                                    // q divided by 3
    x = q ^ rotl8_(q, 1) ^ rotl8_(q, 2) ^ rotl8_(q, 3) ^ rotl8_(q, 4);
    box[p] = (x ^ 99) & 255;
  } while (p !== 1);
  box[0] = 99;
  return box;
}
var AES_SBOX_ = aesSbox_();
/** The 11 round keys of AES-128, as 176 bytes. */
function aesKeys_(key) {
  var w = [], i, j, t, rc = 1, S = AES_SBOX_;
  for (i = 0; i < 16; i++) w.push(key[i] & 255);
  for (i = 16; i < 176; i += 4) {
    t = [w[i - 4], w[i - 3], w[i - 2], w[i - 1]];
    if (i % 16 === 0) { t = [S[t[1]] ^ rc, S[t[2]], S[t[3]], S[t[0]]]; rc = xtime_(rc); }
    for (j = 0; j < 4; j++) w.push(w[i - 16 + j] ^ t[j]);
  }
  return w;
}
/** Encrypts one 16-byte block. */
function aesBlock_(w, inp) {
  var S = AES_SBOX_, s = [], t, r, c, row, i, a0, a1, a2, a3;
  for (i = 0; i < 16; i++) s.push((inp[i] & 255) ^ w[i]);
  for (r = 1; r <= 10; r++) {
    t = [];
    for (c = 0; c < 4; c++) for (row = 0; row < 4; row++) t[row + 4 * c] = S[s[row + 4 * ((c + row) % 4)]];
    if (r < 10) {
      s = [];
      for (c = 0; c < 4; c++) {
        a0 = t[4 * c]; a1 = t[4 * c + 1]; a2 = t[4 * c + 2]; a3 = t[4 * c + 3];
        s[4 * c] = xtime_(a0) ^ xtime_(a1) ^ a1 ^ a2 ^ a3;
        s[4 * c + 1] = a0 ^ xtime_(a1) ^ xtime_(a2) ^ a2 ^ a3;
        s[4 * c + 2] = a0 ^ a1 ^ xtime_(a2) ^ xtime_(a3) ^ a3;
        s[4 * c + 3] = xtime_(a0) ^ a0 ^ a1 ^ a2 ^ xtime_(a3);
      }
    } else s = t;
    for (i = 0; i < 16; i++) s[i] ^= w[16 * r + i];
  }
  return s;
}
/** Multiplication in GF(2^128) as GCM defines it. */
function gmul_(X, H) {
  var Z = B0_, V = H, R = GCM_R_, i;
  for (i = 127; i >= 0; i--) {
    if ((X >> BigInt(i)) & B1_) Z ^= V;
    V = (V & B1_) ? (V >> B1_) ^ R : V >> B1_;
  }
  return Z;
}
/** AES-128-GCM with a 12-byte nonce and no associated data. Returns ciphertext followed by the 16-byte tag. */
function gcm_(key, nonce, plain) {
  var w = aesKeys_(key), H = b2n_(aesBlock_(w, new Uint8Array(16))), ctr = cat_([nonce, [0, 0, 0, 1]]), j0 = cat_([ctr]);
  var ct = new Uint8Array(plain.length), off, j, k, ks, y = B0_, v;
  for (off = 0; off < plain.length; off += 16) {
    for (k = 15; k >= 12; k--) { ctr[k] = (ctr[k] + 1) & 255; if (ctr[k] !== 0) break; }
    ks = aesBlock_(w, ctr);
    for (j = 0; j < 16 && off + j < plain.length; j++) ct[off + j] = plain[off + j] ^ ks[j];
  }
  for (off = 0; off < ct.length; off += 16) {
    v = B0_;
    for (j = 0; j < 16; j++) v = (v << B8_) | BigInt(off + j < ct.length ? ct[off + j] : 0);
    y = gmul_(y ^ v, H);
  }
  y = gmul_(y ^ BigInt(ct.length * 8), H);
  var mask = b2n_(aesBlock_(w, j0));
  return cat_([ct, n2b_(y ^ mask, 16)]);
}

/* ---------- notifications: Web Push ---------- */

/** RFC 8291 aes128gcm: one record, a fresh key pair and salt per message. Returns the request body. */
function encryptPush_(uaPub, auth, plain) {
  if (!decodePoint_(uaPub) || auth.length !== 16) throw new Error('Invalid push keys');
  if (plain.length > 3000) throw new Error('Notification too large');
  var d = newScalar_(), asPub = pubFromPriv_(d), shared = ecdh_(d, uaPub), salt = rand_(16);
  var ikm = hkdf_(auth, shared, cat_([ascii_('WebPush: info\0'), uaPub, asPub]), 32);
  var cek = hkdf_(salt, ikm, ascii_('Content-Encoding: aes128gcm\0'), 16);
  var nonce = hkdf_(salt, ikm, ascii_('Content-Encoding: nonce\0'), 12);
  var ct = gcm_(cek, nonce, cat_([plain, [2]]));
  return cat_([salt, [0, 0, 16, 0], [65], asPub, ct]);
}
var PUSH_HOSTS_ = ['web.push.apple.com', 'fcm.googleapis.com', 'updates.push.services.mozilla.com'];
/** The host of a push endpoint if it is on the allow-list (https, no user info, no port, a known service), else ''. */
function pushHost_(endpoint) {
  var ep = typeof endpoint === 'string' ? endpoint : '';
  if (!ep || ep.length > 2000) return '';
  var m = /^https:\/\/([a-z0-9.-]+)(?:[\/?][\x21-\x22\x24-\x5b\x5d-\x7e]*)?$/.exec(ep);
  if (!m) return '';
  var host = m[1], labels = host.split('.'), i;
  for (i = 0; i < labels.length; i++) if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(labels[i])) return '';
  if (PUSH_HOSTS_.indexOf(host) >= 0) return host;
  if (host.length > 19 && host.slice(-19) === '.notify.windows.com') return host;
  return host.length > 15 && host.slice(-15) === '.push.apple.com' ? host : '';
}
/** The signing key pair of this script: made once, kept in the script properties, reused afterwards. */
function keys_() {
  var props = PropertiesService.getScriptProperties(), pub = props.getProperty('PUSH_PUB'), priv = props.getProperty('PUSH_PRIV');
  if (pub && priv) return { priv: b2n_(unb64u_(priv)), pub: unb64u_(pub) };
  var d = newScalar_(), p = pubFromPriv_(d);
  props.setProperty('PUSH_PRIV', b64u_(n2b_(d, 32)));
  props.setProperty('PUSH_PUB', b64u_(p));
  return { priv: d, pub: p };
}
/** The Authorization header value (RFC 8292): a JWT for the endpoint's origin, valid for 12 hours. */
var VAPID_MEMO_ = null;
function vapid_(host) {
  if (VAPID_MEMO_ && VAPID_MEMO_[host]) return VAPID_MEMO_[host];
  var v = vapidMake_(host);
  if (VAPID_MEMO_) VAPID_MEMO_[host] = v;
  return v;
}
function vapidMake_(host) {
  var sub = PropertiesService.getScriptProperties().getProperty('PUSH_SUB');
  if (!sub) throw new Error('Turn on notifications on a device first');
  var k = keys_(), exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  var data = b64u_(ascii_('{"typ":"JWT","alg":"ES256"}')) + '.' + b64u_(utf8_(JSON.stringify({ aud: 'https://' + host, exp: exp, sub: sub })));
  return 'vapid t=' + data + '.' + b64u_(ecdsaSign_(k.priv, ascii_(data))) + ', k=' + b64u_(k.pub);
}

/* ---------- notifications: devices ---------- */

function devSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(T_.dev)) ss.insertSheet(T_.dev).setFrozenRows(1);
  ensureHead_(T_.dev, DEV_HEAD_);
  return sheet_(T_.dev);
}
function devices_() {
  devSheet_();
  return rows_(T_.dev, DEV_HEAD_.length).map(function (r, i) {
    return { row: i + 2, label: s_(r[0]), endpoint: s_(r[1]), p256dh: s_(r[2]), auth: s_(r[3]) };
  }).filter(function (d) { return d.endpoint; });
}
function findDevice_(endpoint) {
  var list = devices_();
  for (var i = 0; i < list.length; i++) if (list[i].endpoint === endpoint) return list[i];
  return null;
}
function dropDevice_(endpoint) {
  var d = endpoint ? findDevice_(endpoint) : null;
  if (!d) return false;
  devSheet_().deleteRow(d.row);
  return true;
}
function noteSent_(endpoint, status) {
  var d = findDevice_(endpoint);
  if (d) putRow_(sheet_(T_.dev), d.row, [null, null, null, null, null, status, nowText_()], [null, null, null, null, null, 'n', 's']);
}
function validKeys_(p256dh, auth) {
  try { return !!decodePoint_(unb64u_(p256dh)) && unb64u_(auth).length === 16; } catch (err) { return false; }
}
function detail_(t) { return s_(t).replace(/https?:\/\/\S+/gi, '[address]').replace(/[A-Za-z0-9_-]{32,}/g, '[…]').replace(/\s+/g, ' ').slice(0, 120); }
/** Saves (or updates, matched by endpoint) a device. The label falls back to the sync device name, then 'Device'. */
function subscribe_(body) {
  var sub = body.sub && typeof body.sub === 'object' ? body.sub : {}, keys = sub.keys && typeof sub.keys === 'object' ? sub.keys : {};
  var endpoint = s_(sub.endpoint), host = pushHost_(endpoint);
  if (!host) throw new Error('Not a known push service');
  var p256dh = s_(keys.p256dh), auth = s_(keys.auth);
  if (!validKeys_(p256dh, auth)) throw new Error('Invalid push keys');
  var label = s_(body.label).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 40).trim()
    || s_(body.device).replace(/[^A-Za-z0-9 ._-]/g, '').slice(0, 40).trim() || 'Device';
  var origin = s_(body.origin);
  // Only an https site address is kept; a local test address (http://localhost:port) is accepted but never stored.
  if (/^https:\/\/[a-z0-9.-]+$/.test(origin) && origin.length <= 255 && !/^https:\/\/(localhost|[0-9.]+)$/.test(origin)) PropertiesService.getScriptProperties().setProperty('PUSH_SUB', origin);
  var sh = devSheet_(), d = findDevice_(endpoint);
  if (!d && devices_().length >= 20) throw new Error('Too many devices');
  if (d) putRow_(sh, d.row, [label, endpoint, p256dh, auth], ['t', 't', 't', 't']);
  else putRow_(sh, sh.getLastRow() + 1, [label, endpoint, p256dh, auth, nowText_(), '', ''], ['t', 't', 't', 't', 's', 'n', 's']);
  return { label: label, host: host };
}
/**
 * Sends one notification. device is { endpoint, p256dh, auth } (base64url), payload a plain object.
 * Returns { status, host, removed, detail }: status is the push service's HTTP code, or 0 when the request itself failed (the device is kept).
 * detail is '' for a 2xx answer; otherwise a short cleaned excerpt of the push service's reply or of the error (addresses and long tokens masked).
 * A 404 or 410 means the device is gone, so its row is removed and removed is true. Other codes are noted in the device's row.
 * Throws for an endpoint that is not on the allow-list, bad keys, or a payload over 3000 bytes.
 */
function sendPush_(device, payload) {
  var endpoint = s_(device && device.endpoint), host = pushHost_(endpoint);
  if (!host) throw new Error('Not a known push service');
  var plain = utf8_(JSON.stringify(payload));
  var body = encryptPush_(unb64u_(device.p256dh), unb64u_(device.auth), plain), status = 0, detail = '';
  var headers = { Authorization: vapid_(host), TTL: '86400', Urgency: 'high', 'Content-Encoding': 'aes128gcm' };
  try {
    var resp = UrlFetchApp.fetch(endpoint, { method: 'post', contentType: 'application/octet-stream', headers: headers, payload: sb_(body), muteHttpExceptions: true });
    status = resp.getResponseCode();
    if (status < 200 || status > 299) { try { detail = detail_(resp.getContentText()); } catch (err2) { detail = ''; } }
  } catch (err) { status = 0; detail = detail_(err && err.message ? err.message : err); }
  var removed = status === 404 || status === 410;
  if (removed) dropDevice_(endpoint); else noteSent_(endpoint, status);
  return { status: status, host: host, removed: removed, detail: detail };
}
function pushTest_() {
  if (!PropertiesService.getScriptProperties().getProperty('PUSH_SUB')) throw new Error('Turn on notifications on a device first');
  var results = [];
  devices_().slice(0, 10).forEach(function (d) {
    var r;
    try { r = sendPush_(d, { title: 'CFA Review', body: 'Test notification', url: './' }); }
    catch (err) { r = { status: -1, host: pushHost_(d.endpoint), detail: detail_(err && err.message ? err.message : err) }; noteSent_(d.endpoint, -1); }
    results.push({ label: d.label, host: r.host, status: r.status, detail: r.detail || '' });
  });
  return { results: results };
}

/* ---------- pace ledger ---------- */

var PACE_T_ = { set: 'Pace Settings', days: 'Pace Days', marks: 'Pace Marks', now: 'Pace Now' };
/** Key, label and note for each setting. The notes describe the setting and give no example values. */
var PACE_SET_ = [
  ['on', 'Pace on', 'Yes turns the ledger on. Blank or no leaves it off.'],
  ['start', 'Start date', 'First day of the ledger. Nothing before it opens arrears.'],
  ['laterBy', 'Later window finish by', 'Last day, inclusive, of the later window. The minimum line runs to it.'],
  ['earlierBy', 'Earlier window finish by', 'Last day, inclusive, of the earlier window. The target line runs to it.'],
  ['decideBy', 'Earlier window decide by', 'The day after this date the target line is dropped, unless the earlier window is booked.'],
  ['booked', 'Earlier window booked', 'Yes or no. Yes keeps the target line for good.'],
  ['wd', 'Weight weekday', 'Whole number, 0 or more, for each Monday to Friday. Days with more weight carry more of the plan.'],
  ['sat', 'Weight Saturday', 'Whole number, 0 or more.'],
  ['sun', 'Weight Sunday', 'Whole number, 0 or more. The three weights cannot all be 0.'],
  ['cure', 'Cure days', 'Whole number, 0 or more. How many days a missed session waits on the pile before it is folded into the plan.'],
  ['dow', 'Re-base weekday', 'Day of the week (Mon to Sun) when the lines are re-based. Blank means Mon.'],
  ['done', 'Done statuses', 'Progress statuses that count a pack as done, separated by commas. Blank reads cell R13 of the Curriculum tab.'],
  ['keepL', 'Keep longest after reset', 'Yes or no. Blank means yes.'],
  ['keepM', 'Keep month count after reset', 'Yes or no. Blank means yes.']
];
var PACE_DAYS_HEAD_ = ['Date', 'Min due', 'Target due', 'Sessions', 'Met', 'Owed', 'Paid to pile', 'Opened', 'Snapped', 'Pile after', 'Kept', 'Quiz', 'Streak after', 'Marks'];
var PACE_MARKS_HEAD_ = ['Date', 'Kind', 'Line', 'Packs left (raw)', 'Packs (whole)', 'Finish by', 'Day number before', 'Day number after', 'Rate before', 'Rate after', 'Snapped', 'Note', 'Made at'];
/** Key, label and cell kind (s text, d date, n number, b yes/no, j JSON) of each row of Pace Now, from row 2 down. */
var PACE_NOW_ = [
  ['status', 'Status', 's'], ['today', 'Today', 'd'], ['owedToday', 'Owed today', 'n'], ['minToday', 'Min today', 'n'], ['targetToday', 'Target today', 'n'],
  ['pileTotal', 'Pile total', 'n'], ['pile', 'Pile', 'j'], ['streak', 'Streak', 'n'], ['streakAtRisk', 'Streak at risk', 'b'], ['longestStreak', 'Longest streak', 'n'],
  ['keptThisMonth', 'Days kept this month', 'n'], ['minRate', 'Min rate', 'n'], ['targetRate', 'Target rate', 'n'], ['targetOn', 'Target on', 'b'],
  ['laterDaysLeft', 'Later window days left', 'n'], ['earlierDaysLeft', 'Earlier window days left', 'n'], ['behindLater', 'Behind later line', 'n'],
  ['behindEarlier', 'Behind earlier line', 'n'], ['lastRebase', 'Last re-base', 'j'], ['decidedThrough', 'Decided through', 'd'], ['updated', 'Updated', 's'], ['hash', 'Hash', 's']
];

/* Dates in the pace code are YYYY-MM-DD text; all arithmetic goes through Date.UTC so no time zone can move a day. */
function ymdMs_(ymd) { return Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7)) - 1, Number(ymd.slice(8, 10))); }
function ymdAdd_(ymd, n) {
  var d = new Date(ymdMs_(ymd) + n * 86400000);
  return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
}
/** Day of the week, 0 = Sunday. */
function ymdDow_(ymd) { return new Date(ymdMs_(ymd)).getUTCDay(); }
/** Whole days from b to a (a minus b). */
function ymdDiff_(a, b) { return Math.round((ymdMs_(a) - ymdMs_(b)) / 86400000); }
function paceR6_(x) { return Math.round(x * 1e6) / 1e6; }
function paceR2_(x) { return Math.round(x * 100) / 100; }
/** Weight of a day of the week (0 = Sunday); w is [weekday, Saturday, Sunday]. */
function paceWd_(w, dow) { return dow === 0 ? w[2] : (dow === 6 ? w[1] : w[0]); }
/** Sum of the weights over n days starting at ymd. */
function paceSpan_(w, ymd, n) {
  if (n <= 0) return 0;
  var t = Math.floor(n / 7) * (5 * w[0] + w[1] + w[2]), dow = ymdDow_(ymd), r = n % 7, i;
  for (i = 0; i < r; i++) t += paceWd_(w, (dow + i) % 7);
  return t;
}
/** A line from day R to day W (inclusive) for P packs left (may be a decimal); Pi is P rounded up, T the total weight of the window. */
function paceLine_(R, W, P, w) {
  var Pi = Math.max(0, Math.ceil(P - 1e-9)), T = paceSpan_(w, R, ymdDiff_(W, R) + 1);
  return { R: R, W: W, P: P, Pi: Pi, T: T, rate: T > 0 ? Pi / T : 0 };
}
/** Packs expected by the end of day d: the share of Pi up to d, rounded up, in whole-number arithmetic. */
function paceCum_(line, d, w) {
  if (!line || line.T <= 0 || d < line.R) return 0;
  var e = d > line.W ? line.W : d, c = paceSpan_(w, line.R, ymdDiff_(e, line.R) + 1);
  return Math.floor((line.Pi * c + line.T - 1) / line.T);
}
function paceDay_(line, d, w) { return paceCum_(line, d, w) - paceCum_(line, ymdAdd_(d, -1), w); }

function paceBlank_(v) { return v === null || v === undefined || v === ''; }
/** Labels of the required settings that are missing or unusable. */
function paceMissing_(st) {
  var out = [], w = st.w || [];
  function add(key) { PACE_SET_.forEach(function (r) { if (r[0] === key) out.push(r[1]); }); }
  if (paceBlank_(st.start)) add('start');
  if (paceBlank_(st.laterBy)) add('laterBy');
  if (paceBlank_(st.earlierBy)) add('earlierBy');
  if (paceBlank_(st.decideBy)) add('decideBy');
  if (st.booked !== true && st.booked !== false) add('booked');
  if (paceBlank_(w[0])) add('wd');
  if (paceBlank_(w[1])) add('sat');
  if (paceBlank_(w[2])) add('sun');
  if (paceBlank_(st.cure)) add('cure');
  if (st.dow === null) add('dow');
  return out;
}
/** null when the ledger can run; else { status, missing } for off, missing settings or settings that cannot make a line. */
function paceGate_(st) {
  if (!st || !st.on) return { status: 'off', missing: [] };
  var miss = paceMissing_(st);
  if (miss.length) return { status: 'needs settings: ' + miss.join(', '), missing: miss };
  if (paceLine_(st.start, st.laterBy, 0, st.w).T <= 0 || paceLine_(st.start, st.earlierBy, 0, st.w).T <= 0) return { status: 'bad settings', missing: [] };
  return null;
}
function paceMarkLabel_(kind, line) { return kind === 'weekly' ? 'weekly ' + line : kind; }

/**
 * The whole ledger as a pure function: no Apps Script calls. Replays every day from the start date to today.
 *   st            settings { on, start, laterBy, earlierBy, decideBy, booked, w: [weekday, Saturday, Sunday], cure, dow (0 = Sunday), keepLongest, keepMonth }
 *   sessions      { YYYY-MM-DD: packs finished for the first time that day }
 *   quizDates     dates currently held in the quiz tab; answerDates dates of the answer log
 *   packsLeft     packs left now (may be a decimal), or null when unknown
 *   hist          { marks: [saved marks], through: last day already decided }
 * Start-of-day decisions for days up to the decided-through day come only from saved marks; later days are evaluated and make new marks.
 * Returns { status, missing, days, newMarks, through, now }.
 */
function paceCompute_(st, sessions, quizDates, packsLeft, today, hist, answerDates) {
  hist = hist || {}; sessions = sessions || {};
  var res = { status: '', missing: [], days: [], newMarks: [], through: s_(hist.through), now: {} };
  var gate = paceGate_(st);
  if (gate) { res.status = gate.status; res.missing = gate.missing; res.now = { status: gate.status }; return res; }
  var pl = packsLeft === null || packsLeft === undefined || s_(packsLeft) === '' ? NaN : Number(packsLeft);
  if (isNaN(pl)) { res.status = 'needs curriculum'; res.now = { status: res.status }; return res; }
  var w = st.w, start = st.start, dowN = st.dow === undefined ? 1 : st.dow, saved = hist.marks || [], through0 = s_(hist.through);
  var savedKeys = {}, byDay = {}, snapDay = {}, quizSet = {}, lastMarkDay = '';
  saved.forEach(function (m) {
    if (!m || !isDay_(m.date)) return;
    savedKeys[m.date + '|' + m.kind + '|' + m.line] = true;
    if (m.kind === 'quiz') { quizSet[m.date] = true; return; }
    (byDay[m.date] = byDay[m.date] || []).push(m);
    if (m.kind === 'snap') snapDay[m.date] = true;
    if (m.date > lastMarkDay) lastMarkDay = m.date;
  });
  var through = through0 > lastMarkDay ? through0 : lastMarkDay;
  // Quiz days: the saved ones and the dates now in the tab; a date not saved yet becomes a mark once.
  var quizNew = [];
  (quizDates || []).forEach(function (q) {
    if (!isDay_(q) || q > today) return;
    quizSet[q] = true;
    if (!savedKeys[q + '|quiz|-']) {
      savedKeys[q + '|quiz|-'] = true;
      quizNew.push({ date: q, kind: 'quiz', line: '-', p: '', pi: '', finish: '', dayBefore: '', dayAfter: '', rateBefore: '', rateAfter: '', snapped: '', note: 'quiz day', T: '' });
    }
  });
  quizNew.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
  if (today < start) { res.status = 'not started'; res.newMarks = quizNew; res.now = { status: res.status }; return res; }

  // Kept days and the streak, over all history.
  var keep = {}, first = '', k;
  function keeper(ymd) { if (isDay_(ymd) && ymd <= today) { keep[ymd] = true; if (!first || ymd < first) first = ymd; } }
  for (k in sessions) if (Object.prototype.hasOwnProperty.call(sessions, k) && Number(sessions[k]) > 0) keeper(k);
  (answerDates || []).forEach(keeper);
  for (k in quizSet) if (Object.prototype.hasOwnProperty.call(quizSet, k)) keeper(k);
  var run = 0, longest = 0, keptMonth = 0, streakAfter = {}, d;
  if (first) for (d = first; d <= today; d = ymdAdd_(d, 1)) {
    if (keep[d]) run++; else if (d < today) run = 0;
    if (run > longest) longest = run;
    streakAfter[d] = run;
    if (keep[d] && d.slice(0, 7) === today.slice(0, 7)) keptMonth++;
  }

  // The ledger.
  var remaining = 0;
  for (k in sessions) if (Object.prototype.hasOwnProperty.call(sessions, k) && k >= start && k <= today) remaining += Number(sessions[k]) || 0;
  var lm = null, lt = null, tgtOn = true, pile = [], pend = 0, lastMin = null, lastAny = null, labels, did;
  function emit(m) {
    var key = m.date + '|' + m.kind + '|' + m.line;
    if (savedKeys[key]) return;
    savedKeys[key] = true;
    res.newMarks.push(m);
    labels.push(paceMarkLabel_(m.kind, m.line));
    note(m);
  }
  function note(m) {
    if (m.kind === 'target off') return;
    var r = { date: m.date, kind: m.kind, before: m.dayBefore === '' ? null : m.dayBefore, after: m.dayAfter === '' ? null : m.dayAfter };
    lastAny = r;
    if (m.line !== 'target') lastMin = r;
  }
  function mk(day, kind, which, P, nMin, nTgt, oMin, oTgt, snapped, text) {
    var a = which === 'target' ? nTgt : nMin, b = which === 'target' ? oTgt : oMin;
    var m = { date: day, kind: kind, line: which, p: P, pi: a ? a.Pi : '', finish: a ? a.W : '', dayBefore: '', dayAfter: '', rateBefore: '', rateAfter: '', snapped: snapped || '', note: text || '', T: a ? a.T : '' };
    if (which === 'both' && nTgt) m.finish = nMin.W + '/' + nTgt.W;
    if (a) { m.dayAfter = paceDay_(a, day, w); m.rateAfter = paceR2_(a.rate); }
    if (b) { m.dayBefore = paceDay_(b, day, w); m.rateBefore = paceR2_(b.rate); }
    return m;
  }
  function applySaved(day, m, P) {
    var fin = s_(m.finish).split('/'), p = m.p === '' || m.p === null || isNaN(Number(m.p)) ? P : Number(m.p), wm = day_(fin[0]), wt = fin[1] ? day_(fin[1]) : '';
    labels.push(paceMarkLabel_(m.kind, m.line));
    if (m.kind === 'target off') { tgtOn = false; lt = null; return; }
    if (m.line === 'target') { if (tgtOn && wm) lt = paceLine_(day, wm, p, w); }
    else {
      if (wm) lm = paceLine_(day, wm, p, w);
      if (m.line === 'both' && tgtOn) { wt = wt || (lt ? lt.W : st.earlierBy); lt = paceLine_(day, wt, p, w); }
    }
    note(m);
    if (m.line !== 'target') did.min = true;
    if (m.line !== 'min') did.tgt = true;
  }
  function datesStep(day, P) {
    if (!lm || savedKeys[day + '|dates|both'] || savedKeys[day + '|dates|min']) return;
    if (lm.W === st.laterBy && (!tgtOn || !lt || lt.W === st.earlierBy)) return;
    var oMin = lm, oTgt = lt, which = tgtOn && lt ? 'both' : 'min';
    lm = paceLine_(day, st.laterBy, P, w);
    if (which === 'both') lt = paceLine_(day, st.earlierBy, P, w);
    emit(mk(day, 'dates', which, P, lm, lt, oMin, oTgt, '', 'finish-by date changed'));
    did.min = true; did.tgt = true;
  }

  var out = res.days, P, oMin, oTgt, m, tg, s, met, surplus, paid, opened, snapped, owed, nextD, decided, i, keepPile;
  for (d = start; d <= today; d = ymdAdd_(d, 1)) {
    P = paceR6_(pl + remaining);
    labels = []; did = { min: false, tgt: false };
    oMin = lm; oTgt = lt;
    if (through && d <= through) {
      (byDay[d] || []).forEach(function (sm) { applySaved(d, sm, P); });
      if (!lm) { lm = paceLine_(d, st.laterBy, P, w); lt = tgtOn ? paceLine_(d, st.earlierBy, P, w) : null; emit(mk(d, 'start', 'both', P, lm, lt, null, null, '', 'start')); }
      if (d === today) datesStep(d, P);
    } else {
      if (d === start || !lm) {
        lm = paceLine_(d, st.laterBy, P, w); lt = tgtOn ? paceLine_(d, st.earlierBy, P, w) : null;
        emit(mk(d, 'start', 'both', P, lm, lt, null, null, '', 'start'));
        did.min = true; did.tgt = true;
      }
      if (tgtOn && st.booked !== true && d > st.decideBy) {
        tgtOn = false;
        emit(mk(d, 'target off', 'target', P, null, null, null, oTgt || lt, '', 'earlier window not booked by the decide-by day'));
        lt = null;
      }
      if (d === today) datesStep(d, P);
      if (pend > 0 && !did.min) {
        var which = tgtOn && lt ? 'both' : 'min';
        oMin = lm; oTgt = lt;
        lm = paceLine_(d, lm.W, P, w);
        if (which === 'both') lt = paceLine_(d, lt.W, P, w);
        emit(mk(d, 'snap', which, P, lm, lt, oMin, oTgt, pend, 'snapped ' + pend));
        did.min = true; did.tgt = true;
      }
      pend = 0;
      if (ymdDow_(d) === dowN && d !== start) {
        if (!did.min && lm && lm.W >= d && pile.length === 0 && Math.ceil(P - 1e-9) < lm.Pi - paceCum_(lm, ymdAdd_(d, -1), w)) {
          oMin = lm; lm = paceLine_(d, lm.W, P, w);
          emit(mk(d, 'weekly', 'min', P, lm, null, oMin, null, '', ''));
        }
        if (tgtOn && lt && !did.tgt && lt.W >= d) {
          oTgt = lt; lt = paceLine_(d, lt.W, P, w);
          emit(mk(d, 'weekly', 'target', P, null, lt, null, oTgt, '', ''));
        }
      }
    }
    // The day itself.
    m = paceDay_(lm, d, w);
    tg = tgtOn && lt ? paceDay_(lt, d, w) : null;
    s = Number(sessions[d]) || 0;
    met = Math.min(s, m); surplus = s - met; paid = 0;
    for (i = 0; i < pile.length && surplus > 0; i++) {
      var take = Math.min(pile[i].n, surplus);
      pile[i].n -= take; surplus -= take; paid += take;
    }
    pile = pile.filter(function (it) { return it.n > 0; });
    opened = 0; snapped = 0; owed = 0;
    if (d < today) {
      if (m - met > 0) { opened = m - met; pile.push({ o: d, due: ymdAdd_(d, st.cure), n: opened }); }
      nextD = ymdAdd_(d, 1);
      decided = !!through && nextD <= through;
      if (decided ? snapDay[nextD] : true) {
        keepPile = [];
        pile.forEach(function (it) { if (it.due <= d) snapped += it.n; else keepPile.push(it); });
        pile = keepPile;
        if (!decided) pend = snapped;
      }
    } else owed = m - met;
    var total = 0;
    pile.forEach(function (it) { total += it.n; });
    if (quizSet[d]) labels.push('quiz');
    out.push({ date: d, min: m, target: tg, sessions: s, met: met, owed: owed, paid: paid, opened: opened, snapped: snapped, pile: total, kept: !!keep[d], quiz: !!quizSet[d], streak: streakAfter[d] || 0, marks: labels.join(', ') });
    remaining -= s;
  }

  var last = out[out.length - 1], done = pl <= 0, reset = (streakAfter[today] || 0) === 0;
  var behind = function (line) { return line ? paceR6_(pl - (line.Pi - paceCum_(line, today, w))) : null; };
  var left = function (line) { return line ? Math.max(0, ymdDiff_(line.W, today) + 1) : null; };
  res.newMarks = res.newMarks.concat(quizNew);
  res.status = done ? 'done' : 'ok';
  res.through = today;
  res.now = {
    status: res.status, today: today, owedToday: done ? 0 : last.owed, minToday: done ? 0 : last.min, targetToday: tgtOn && lt ? (done ? 0 : last.target) : null,
    pileTotal: last.pile, pile: pile.map(function (it) { return [it.o, it.due, it.n]; }),
    streak: streakAfter[today] || 0, streakAtRisk: !keep[today], longestStreak: reset && st.keepLongest === false ? null : longest,
    keptThisMonth: reset && st.keepMonth === false ? null : keptMonth,
    minRate: paceR2_(lm.rate), targetRate: tgtOn && lt ? paceR2_(lt.rate) : null, targetOn: !!(tgtOn && lt),
    laterDaysLeft: left(lm), earlierDaysLeft: tgtOn && lt ? left(lt) : null,
    behindLater: done ? 0 : behind(lm), behindEarlier: tgtOn && lt ? (done ? 0 : behind(lt)) : null,
    lastRebase: lastMin || lastAny, decidedThrough: today
  };
  return res;
}

/* ---------- pace ledger: the sheet side ---------- */

function paceYes_(v) { return /^y(es)?$/i.test(s_(v)); }
function paceInt_(v) { var t = s_(v); return /^\d+$/.test(t) ? Number(t) : null; }
/** Reads the Value column of Pace Settings by label; a missing or unusable value comes back as null. */
function paceParse_(vals) {
  var by = {};
  (vals || []).forEach(function (r) { var l = s_(r[0]).toLowerCase(); if (l && !(l in by)) by[l] = r[1]; });
  function raw(key) { var l = ''; PACE_SET_.forEach(function (r) { if (r[0] === key) l = r[1].toLowerCase(); }); return by[l]; }
  function date(key) { var v = raw(key); return day_(v) || null; }
  function yn(key) { var t = s_(raw(key)).toLowerCase(); return t === 'yes' || t === 'y' ? true : (t === 'no' || t === 'n' ? false : null); }
  var dows = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'], dw = s_(raw('dow')).slice(0, 3).toLowerCase(), di = dw ? dows.indexOf(dw) : 1;
  var kl = yn('keepL'), km = yn('keepM');
  return {
    on: paceYes_(raw('on')), start: date('start'), laterBy: date('laterBy'), earlierBy: date('earlierBy'), decideBy: date('decideBy'), booked: yn('booked'),
    w: [paceInt_(raw('wd')), paceInt_(raw('sat')), paceInt_(raw('sun'))], cure: paceInt_(raw('cure')), dow: di < 0 ? null : di,
    done: s_(raw('done')), keepLongest: kl === null ? true : kl, keepMonth: km === null ? true : km
  };
}
function paceSettings_() {
  var sh = sheet_(PACE_T_.set);
  return paceParse_(sh.getRange(1, 1, Math.max(1, Math.min(30, sh.getMaxRows())), 3).getValues());
}
function paceDone_(st) {
  var list = [];
  function add(text) { s_(text).split(',').forEach(function (x) { x = s_(x).toLowerCase(); if (x) list.push(x); }); }
  add(st.done);
  if (!list.length) {
    var cur = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Curriculum');
    if (cur) add(cur.getRange(13, 18).getValue());
  }
  if (!list.length) STATUSES_.slice(1).forEach(function (x) { list.push(x.toLowerCase()); });
  return list;
}
function paceCol_(name, col) {
  var sh = sheet_(name), last = sh.getLastRow();
  return last < 2 ? [] : sh.getRange(2, col, last - 1, 1).getValues();
}
/** One read each of the progress, answer log, quiz, named-range, marks and Pace Now cells. */
function paceInputs_(st) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), done = paceDone_(st), sessions = {}, firstOf = {}, answers = [], quizzes = [];
  var prog = rows_(T_.prog, 6);
  prog.forEach(function (r) {
    var id = id_(r[0]), when = day_(r[5]);
    if (!isId_(id) || done.indexOf(s_(r[3]).toLowerCase()) < 0 || !when) return;
    if (!firstOf[id] || when < firstOf[id]) firstOf[id] = when;
  });
  Object.keys(firstOf).forEach(function (id) { sessions[firstOf[id]] = (sessions[firstOf[id]] || 0) + 1; });
  paceCol_(T_.log, 1).forEach(function (r) { var x = day_(r[0]); if (x) answers.push(x); });
  paceCol_(T_.quiz, 8).forEach(function (r) { var x = day_(r[0]); if (x) quizzes.push(x); });
  var rng = ss.getRangeByName('CurrPacksLeft'), packs = null;
  if (rng) { var v = rng.getValue(), n = Number(s_(v).replace(/,/g, '')); packs = s_(v) === '' || isNaN(n) ? null : n; }
  var marks = [], msh = sheet_(PACE_T_.marks), mlast = msh.getLastRow();
  if (mlast >= 2) msh.getRange(2, 1, mlast - 1, PACE_MARKS_HEAD_.length).getValues().forEach(function (r) {
    var date = day_(r[0]), kind = s_(r[1]);
    if (!date || !kind) return;
    function num(v) { return s_(v) === '' || isNaN(Number(v)) ? '' : Number(v); }
    var fin = isDate_(r[5]) ? day_(r[5]) : s_(r[5]);
    marks.push({ date: date, kind: kind, line: s_(r[2]), p: num(r[3]), pi: num(r[4]), finish: fin, dayBefore: num(r[6]), dayAfter: num(r[7]), rateBefore: num(r[8]), rateAfter: num(r[9]), snapped: num(r[10]), note: s_(r[11]) });
  });
  var nsh = sheet_(PACE_T_.now), nv = nsh.getRange(1, 1, Math.max(1, Math.min(30, nsh.getMaxRows())), 2).getValues(), by = {};
  nv.forEach(function (r) { if (s_(r[0])) by[s_(r[0])] = r[1]; });
  return { sessions: sessions, answers: answers, quizDates: quizzes, packsLeft: packs, history: { marks: marks, through: day_(by['Decided through']) }, prevHash: s_(by.Hash) };
}
function paceTable_(res) {
  return res.days.map(function (x) {
    return [x.date, x.min, x.target === null ? '' : x.target, x.sessions, x.met, x.owed, x.paid, x.opened, x.snapped, x.pile, x.kept ? 'yes' : '', x.quiz ? 'yes' : '', x.streak, x.marks];
  });
}
function paceCell_(kind, v) {
  if (v === null || v === undefined) return '';
  if (kind === 'b') return v ? 'yes' : 'no';
  if (kind === 'j') return JSON.stringify(v);
  if (kind === 'n') return Number(v);
  return safe_(v);
}
function paceFit_(sh, lastRow) {
  if (sh.getMaxRows() < lastRow) sh.insertRowsAfter(sh.getMaxRows(), lastRow - sh.getMaxRows());
}
function paceStatus_(text) {
  var cell = sheet_(PACE_T_.now).getRange(2, 2);
  cell.setNumberFormat('@'); cell.setValue(safe_(text));
}
function paceWrite_(res) {
  var marks = res.newMarks || [], now = res.now || {}, sh, r;
  if (marks.length) {
    sh = sheet_(PACE_T_.marks); r = sh.getLastRow() + 1; paceFit_(sh, r + marks.length - 1);
    var stamp = nowText_();
    [[1, 3], [6, 1], [12, 2]].forEach(function (c) { sh.getRange(r, c[0], marks.length, c[1]).setNumberFormat('@'); });
    sh.getRange(r, 1, marks.length, PACE_MARKS_HEAD_.length).setValues(marks.map(function (m) {
      return [m.date, m.kind, m.line, m.p, m.pi, safe_(m.finish), m.dayBefore, m.dayAfter, m.rateBefore, m.rateAfter, m.snapped, safe_(m.note), stamp];
    }));
  }
  if (now.today === undefined) { paceStatus_(res.status); return; }
  var rows = paceTable_(res), h = hash_(rows);
  if (h !== res.prevHash) {
    sh = sheet_(PACE_T_.days);
    var last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, PACE_DAYS_HEAD_.length).clearContent();
    paceFit_(sh, rows.length + 1);
    sh.getRange(2, 1, rows.length, 1).setNumberFormat('@'); sh.getRange(2, PACE_DAYS_HEAD_.length, rows.length, 1).setNumberFormat('@');
    sh.getRange(2, 1, rows.length, PACE_DAYS_HEAD_.length).setValues(rows);
  }
  now.updated = nowText_(); now.hash = h;
  sh = sheet_(PACE_T_.now);
  PACE_NOW_.forEach(function (k, i) { if (k[2] !== 'n') sh.getRange(i + 2, 2).setNumberFormat('@'); });
  sh.getRange(2, 2, PACE_NOW_.length, 1).setValues(PACE_NOW_.map(function (k) { return [paceCell_(k[2], now[k[0]])]; }));
}
/** Recomputes the ledger from the sheet and writes it. At most 7 reads (one more only when the done statuses come from the Curriculum tab) and 3 writes. */
function paceRun_() {
  SpreadsheetApp.flush();
  var ss = SpreadsheetApp.getActiveSpreadsheet(), st = paceSettings_(), gate = paceGate_(st);
  if (gate) { paceStatus_(gate.status); return { status: gate.status }; }
  var sheetTz = ss.getSpreadsheetTimeZone(), today = Utilities.formatDate(new Date(), sheetTz, 'yyyy-MM-dd'), inp = paceInputs_(st);
  var res = paceCompute_(st, inp.sessions, inp.quizDates, inp.packsLeft, today, inp.history, inp.answers);
  if (sheetTz !== tz_() && res.now.today !== undefined) res.status = res.now.status = res.status + ' - time zones differ';
  res.prevHash = inp.prevHash;
  paceWrite_(res);
  return res.now;
}
/** Runs the ledger after a sync; whatever goes wrong is written to Pace Now Status and never reaches the sync. */
function paceAfterSync_() {
  try { paceRun_(); }
  catch (err) { try { paceStatus_('error: ' + detail_(err && err.message ? err.message : err)); } catch (err2) { /* the status cell is out of reach too */ } }
}
function paceFromMenu() {
  var lock = LockService.getScriptLock(), now;
  try { lock.waitLock(15000); } catch (err) { dialog_('Busy', '<p>The sheet is busy, try again.</p>'); return; }
  try { now = paceRun_(); } catch (err3) { dialog_('Pace not updated', '<p>' + s_(err3 && err3.message ? err3.message : err3).replace(/[<>&]/g, '') + '</p>'); return; } finally { lock.releaseLock(); }
  dialog_('Pace', '<p>Status: ' + s_(now.status).replace(/[<>&]/g, '') + '.' + (now.today ? ' Owed today: ' + now.owedToday + '.' : '') + '</p>');
}
/** The Pace Now block as an object (read only). */
function paceBlock_() {
  var sh = sheet_(PACE_T_.now), v = sh.getRange(1, 1, Math.max(1, Math.min(30, sh.getMaxRows())), 2).getValues(), by = {}, out = {};
  v.forEach(function (r) { if (s_(r[0])) by[s_(r[0])] = r[1]; });
  PACE_NOW_.forEach(function (k) {
    var x = by[k[1]], t = s_(x);
    if (k[2] === 's') out[k[0]] = isDate_(x) ? stamp_(x) : t;
    else if (t === '' && !isDate_(x)) out[k[0]] = null;
    else if (k[2] === 'd') out[k[0]] = day_(x) || null;
    else if (k[2] === 'n') out[k[0]] = isNaN(Number(t)) ? null : Number(t);
    else if (k[2] === 'b') out[k[0]] = t.toLowerCase() === 'yes';
    else { try { out[k[0]] = JSON.parse(t); } catch (err) { out[k[0]] = null; } }
  });
  return out;
}
/** Makes the four pace tabs with their headers and labels. Existing values are never overwritten. */
function ensurePaceTabs_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [[PACE_T_.set, ['Setting', 'Value', 'Note']], [PACE_T_.days, PACE_DAYS_HEAD_], [PACE_T_.marks, PACE_MARKS_HEAD_], [PACE_T_.now, ['Item', 'Value']]].forEach(function (t) {
    if (!ss.getSheetByName(t[0])) ss.insertSheet(t[0]).setFrozenRows(1);
    ensureHead_(t[0], t[1]);
  });
  var set = sheet_(PACE_T_.set), col = set.getRange(1, 1, Math.max(1, Math.min(30, set.getMaxRows())), 3).getValues(), seen = {}, free = [], i;
  col.forEach(function (r, j) { var l = s_(r[0]).toLowerCase(); if (l) seen[l] = j + 1; else if (j > 0) free.push(j + 1); });
  PACE_SET_.forEach(function (r) {
    var row = seen[r[1].toLowerCase()];
    if (!row) { row = free.shift(); if (!row) return; set.getRange(row, 1).setValue(r[1]); }
    if (!s_(col[row - 1] ? col[row - 1][2] : '')) set.getRange(row, 3).setValue(r[2]);
  });
  var now = sheet_(PACE_T_.now), nv = now.getRange(2, 1, PACE_NOW_.length, 1).getValues();
  for (i = 0; i < PACE_NOW_.length; i++) if (!s_(nv[i][0])) now.getRange(i + 2, 1).setValue(PACE_NOW_[i][1]);
}

/* ---------- app screens: board ---------- */

/** The payload is kept under this many characters; see boardFit_. */
var BOARD_MAX_ = 350000;
/** Label in Curriculum Q1:R20, key, kind (n number, s share, t text, c count of IDs). The ratio label is matched by its start. */
var BOARD_TOTALS_ = [
  ['outcomes', 'outcomes', 'n'], ['modules', 'modules', 'n'], ['topics', 'topics', 'n'], ['packs built', 'packsBuilt', 'n'], ['outcomes with packs', 'outcomesWithPacks', 'n'],
  ['packs done', 'packsDone', 'n'], ['packs expected', 'packsExpected', 'n'], ['packs left', 'packsLeft', 'n'], ['estimated share of expected', 'estShare', 's'],
  ['edition', 'edition', 't'], ['unmapped pack ids', 'unmappedPacks', 'c'], ['unmapped progress ids', 'unmappedProgress', 'c']
];
/** Header (trimmed, lower case, single spaced) and key of each Curriculum Rollup column the app uses. */
var BOARD_COLS_ = [
  ['level', 'level'], ['id', 'id'], ['volume', 'vol'], ['topic', 'topic'], ['name', 'name'], ['2027 status', 'note'], ['2027 class', 'cls'], ['outcomes', 'outcomes'], ['packs built', 'built'],
  ['packs expected', 'expected'], ['packs done', 'done'], ['packs left', 'left'], ['done %', 'pct'], ['estimated share', 'est']
];

/** A number, rounded to two places; blank or text that is not a number gives null. */
function boardNum_(v) {
  if (typeof v === 'number') return isFinite(v) ? paceR2_(v) : null;
  var t = s_(v).replace(/,/g, '');
  return t === '' || isNaN(Number(t)) ? null : paceR2_(Number(t));
}
/** A share as 0..1: 42, 0.42 and "42%" all give 0.42. */
function boardShare_(v) {
  var t = s_(v).replace(/,/g, ''), n;
  if (typeof v === 'number') n = v;
  else if (/%$/.test(t)) n = Number(t.slice(0, -1)) / 100;
  else n = t === '' ? NaN : Number(t);
  if (isNaN(n) || !isFinite(n)) return null;
  return paceR2_(n > 1.000001 ? n / 100 : n);
}
/** How many IDs a cell lists: a number as it is; blank, none or 0 is 0; else the words split on commas and spaces. */
function boardCount_(v) {
  if (typeof v === 'number') return isFinite(v) && v > 0 ? Math.floor(v) : 0;
  var t = s_(v);
  if (t === '' || /^(none|0)$/i.test(t)) return 0;
  if (/^\d+$/.test(t)) return Number(t);
  return t.split(/[,\s]+/).filter(function (x) { return x; }).length;
}
function boardKey_(v) { return s_(v).toLowerCase().replace(/\s+/g, ' '); }

/** Today's Sessions from the last row of Pace Days (columns A to D); null when that row is not today. */
function boardSessionsToday_(today) {
  var sh = sheet_(PACE_T_.days), last = sh.getLastRow();
  if (!today || last < 2) return null;
  var r = sh.getRange(last, 1, 1, 4).getValues()[0];
  return day_(r[0]) === today ? boardNum_(r[3]) : null;
}
/** The pace settings the app shows. Each window is one opens day: the day after its finish-by date. */
function boardSettings_(st) {
  return {
    on: st.on, start: st.start, laterBy: st.laterBy, laterOpens: st.laterBy ? ymdAdd_(st.laterBy, 1) : null,
    earlierBy: st.earlierBy, earlierOpens: st.earlierBy ? ymdAdd_(st.earlierBy, 1) : null, decideBy: st.decideBy, booked: st.booked
  };
}
/** Pace Marks as the ledger reads them, plus the note. Over 60: the newest re-base mark of each line is always kept, then the newest other marks, then older weekly ones; ascending by date. */
function boardMarks_() {
  var sh = sheet_(PACE_T_.marks), last = sh.getLastRow(), all = [];
  if (last >= 2) sh.getRange(2, 1, last - 1, PACE_MARKS_HEAD_.length).getValues().forEach(function (r) {
    var date = day_(r[0]), kind = s_(r[1]);
    if (!date || !kind) return;
    function num(v) { return s_(v) === '' || isNaN(Number(v)) ? '' : Number(v); }
    all.push({ date: date, kind: kind, line: s_(r[2]), p: num(r[3]), pi: num(r[4]), finish: isDate_(r[5]) ? day_(r[5]) : s_(r[5]), before: num(r[6]), after: num(r[7]), rateBefore: num(r[8]), rateAfter: num(r[9]), snapped: num(r[10]), note: s_(r[11]).slice(0, 80), n: all.length });
  });
  function byDate(a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : a.n - b.n); }
  all.sort(byDate);
  if (all.length > 60) {
    // First the newest re-base mark (start, snap, weekly or dates) of each line, so every line keeps its anchor; then the newest other marks; then older weekly ones.
    var keep = {}, count = 0, lines = {};
    function isBase(m) { var k = m.kind.toLowerCase(); return k === 'start' || k === 'snap' || k === 'weekly' || k === 'dates'; }
    function take(m) { if (!keep[m.n]) { keep[m.n] = true; count++; } }
    for (var i = all.length - 1; i >= 0; i--) {
      var ln = all[i].line.toLowerCase();
      if (isBase(all[i]) && !lines[ln]) { lines[ln] = true; take(all[i]); }
    }
    for (var j = all.length - 1; j >= 0 && count < 60; j--) if (!keep[all[j].n] && all[j].kind.toLowerCase() !== 'weekly') take(all[j]);
    for (var w = all.length - 1; w >= 0 && count < 60; w--) if (!keep[all[w].n]) take(all[w]);
    all = all.filter(function (m) { return keep[m.n]; });
  }
  return all.map(function (m) { delete m.n; return m; });
}
/** The labelled totals in Curriculum Q1:R20, whitelisted labels only. Columns A to O are never read. */
function boardTotals_() {
  var v = sheet_('Curriculum').getRange(1, 17, 20, 2).getValues(), t = {}, found = 0;
  BOARD_TOTALS_.forEach(function (k) { t[k[1]] = null; });
  t.ratio = null;
  v.forEach(function (r) {
    var label = boardKey_(r[0]), key = null, kind = 'n';
    if (!label) return;
    if (label.indexOf('estimate ratio') === 0) key = 'ratio';
    else BOARD_TOTALS_.forEach(function (k) { if (k[0] === label) { key = k[1]; kind = k[2]; } });
    if (!key) return;
    found++;
    t[key] = kind === 's' ? boardShare_(r[1]) : (kind === 't' ? s_(r[1]).slice(0, 40) : (kind === 'c' ? boardCount_(r[1]) : boardNum_(r[1])));
  });
  if (!found) throw new Error('Curriculum totals were not found in Q1:R20');
  if (t.packsLeft === null) {
    var rng = SpreadsheetApp.getActiveSpreadsheet().getRangeByName('CurrPacksLeft');
    if (rng) t.packsLeft = boardNum_(rng.getValue());
  }
  return t;
}
/** Topic and Module rows of the Curriculum Rollup, columns found by header name. At most 300 rows. */
function boardRollup_() {
  var sh = sheet_('Curriculum Rollup'), width = Math.min(26, sh.getMaxColumns()), at = {}, missing = [];
  sh.getRange(1, 1, 1, width).getDisplayValues()[0].forEach(function (h, i) {
    var name = boardKey_(h);
    BOARD_COLS_.forEach(function (c) { if (c[0] === name && !(c[1] in at)) at[c[1]] = i; });
  });
  ['level', 'id', 'expected', 'done'].forEach(function (k) { if (!(k in at)) missing.push(k === 'expected' ? 'packs expected' : (k === 'done' ? 'packs done' : k)); });
  if (!('name' in at) && !('topic' in at)) missing.push('name or topic');
  if (missing.length) throw new Error('Curriculum Rollup is missing columns: ' + missing.join(', '));
  var last = sh.getLastRow(), n = Math.min(300, last - 1), rows = [];
  if (n < 1) return rows;
  var shown = sh.getRange(2, 1, n, width).getDisplayValues(), vals = sh.getRange(2, 1, n, width).getValues();
  function text(i, k, cap) { return k in at ? s_(shown[i][at[k]]).slice(0, cap) : ''; }
  function num(i, k) { return k in at ? boardNum_(vals[i][at[k]]) : null; }
  function share(i, k) { return k in at ? boardShare_(vals[i][at[k]]) : null; }
  for (var i = 0; i < n; i++) {
    var lv = text(i, 'level', 20).toLowerCase(), id = id_(text(i, 'id', 20));
    if ((lv !== 'topic' && lv !== 'module') || !id) continue;
    rows.push({
      level: lv === 'topic' ? 'Topic' : 'Module', id: id, vol: text(i, 'vol', 40), topic: text(i, 'topic', 80), name: text(i, 'name', 120), cls: text(i, 'cls', 30), note: lv === 'topic' ? text(i, 'note', 600) : '',
      outcomes: num(i, 'outcomes'), built: num(i, 'built'), expected: num(i, 'expected'), done: num(i, 'done'), left: num(i, 'left'), pct: share(i, 'pct'), est: share(i, 'est')
    });
  }
  return rows;
}
/** Keeps the payload under BOARD_MAX_: drops row notes, then module rows, then all but the newest 20 marks. */
function boardFit_(res) {
  function over() { return JSON.stringify(res).length > BOARD_MAX_; }
  function say(text) { if (!res.notes.curriculum) res.notes.curriculum = text; }
  if (over() && res.curriculum) { res.curriculum.rows.forEach(function (r) { r.note = ''; }); say('Row notes were left out to keep the answer small.'); }
  if (over() && res.curriculum) { res.curriculum.rows = res.curriculum.rows.filter(function (r) { return r.level === 'Topic'; }); say('Module rows were left out to keep the answer small.'); }
  if (over()) res.marks = res.marks.slice(-20);
  return res;
}
/** One call for the app screens. Read only, except that refresh true first runs the same ledger run a push does. */
function board_(body) {
  var refreshed = !!(body && body.refresh === true), st = null;
  if (refreshed) paceAfterSync_();
  var res = {
    version: VERSION_, tz: SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), today: Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'yyyy-MM-dd'), now: nowText_(), refreshed: refreshed,
    pace: null, settings: null, doneStatuses: [], marks: [], curriculum: null, notes: { pace: '', settings: '', marks: '', curriculum: '', totals: '' }
  };
  function part(key, fn) { try { fn(); } catch (err) { res.notes[key] = detail_(err && err.message ? err.message : err) || 'unavailable'; } }
  part('pace', function () {
    var p = paceBlock_(), n = null;
    try { n = boardSessionsToday_(p.today); } catch (err) { n = null; }
    p.sessionsToday = n;
    res.pace = p;
  });
  part('settings', function () { st = paceSettings_(); res.settings = boardSettings_(st); res.doneStatuses = paceDone_(st); });
  part('marks', function () { res.marks = boardMarks_(); });
  part('curriculum', function () {
    var rows = boardRollup_(), totals = null;
    try { totals = boardTotals_(); } catch (err) { res.notes.totals = detail_(err && err.message ? err.message : err); }
    res.curriculum = { rows: rows, totals: totals };
  });
  return boardFit_(res);
}

/* ---------- web app ---------- */

function out_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function doGet() { return out_({ ok: true, data: { app: 'CFA Review', version: VERSION_ } }); }
function doPost(e) {
  var body, raw = e && e.postData ? String(e.postData.contents || '') : '';
  if (raw.length > MAX_BODY_) return out_({ ok: false, error: 'Request too large' });
  try { body = JSON.parse(raw); } catch (err) { return out_({ ok: false, error: 'Bad request' }); }
  var key = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!body || typeof body !== 'object' || !key || !same_(body.key, key)) return out_({ ok: false, error: 'Wrong key', auth: true });
  var lock = LockService.getScriptLock();
  try { lock.waitLock(15000); } catch (err) { return out_({ ok: false, error: 'The sheet is busy, try again' }); }
  try {
    switch (body.action) {
      case 'ping': return out_({ ok: true, data: { version: VERSION_ } });
      case 'pull': markSync_(body); return out_({ ok: true, data: pull_(body) });
      case 'push': return out_({ ok: true, data: push_(body) });
      case 'pushkey': return out_({ ok: true, data: { publicKey: b64u_(keys_().pub) } });
      case 'subscribe': return out_({ ok: true, data: subscribe_(body) });
      case 'unsubscribe': return out_({ ok: true, data: { removed: dropDevice_(s_(body.endpoint)) } });
      case 'pushtest': return out_({ ok: true, data: pushTest_() });
      case 'pace': return out_({ ok: true, data: paceBlock_() });
      case 'board': return out_({ ok: true, data: board_(body) });
      default: return out_({ ok: false, error: 'Unknown action' });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

/* ---------- reminders: settings and plan ---------- */

var REMIND_T_ = { set: 'Reminder Settings', word: 'Reminder Wording', plan: 'Reminder Plan', log: 'Reminder Log', dock: 'Docket Log' };
var REMIND_EVERY_ = 15; // minutes between timer runs; the platform accepts only 1, 5, 10, 15 or 30 for everyMinutes
var DOCKET_MAX_CALLS_ = 60;
var DOCKET_MAX_MS_ = 1200000;
var DOCKET_CODES_MS_ = 900000;
var REMIND_PLAN_HEAD_ = ['Date', 'Slot', 'Time', 'Not kept title', 'Not kept body', 'Kept title', 'Kept body', 'Written by', 'Written at'];
var REMIND_WORD_HEAD_ = ['Slot', 'State', 'Title', 'Body', 'Note'];
var REMIND_LOG_HEAD_ = ['Date', 'Slot', 'Role', 'Planned', 'Due', 'Status', 'State', 'Tries', 'Sent at', 'Badge', 'Devices', 'Title', 'Body', 'Reason', 'Source', 'Updated'];
var REMIND_DOCK_HEAD_ = ['Date', 'Item', 'Code', 'Status', 'Tries', 'Updated', 'Note'];
/** Key, label, kind and note of each setting the owner fills. The notes describe the setting and give no example values. */
var REMIND_SET_ = [
  ['on', 'Reminders on', 'yes/no', 'Yes lets the timer send reminders. Blank or no sends nothing.'],
  ['start', 'Window start', 'time', 'Time of day (HH:MM, sheet time) before which nothing is sent.'],
  ['end', 'Window end', 'time', 'Time of day (HH:MM) after which nothing is sent. Later than Window start, on the same day.'],
  ['first', 'First ask time', 'time', 'Planned time of the first reminder. A Docket tick can bring it earlier, never before Window start.'],
  ['middle', 'Middle times', 'time list', 'Times of the reminders between the first ask and the last call, earliest first, separated by commas. Blank means none.'],
  ['lastMin', 'Last call minutes before end', 'whole number', 'Whole number of minutes before Window end at which the last reminder goes out, not less than the minutes between timer runs. The last call is never held for a calendar event.'],
  ['gap', 'Minimum gap minutes', 'whole number', 'A reminder that comes due when the next one is planned within this many minutes is folded into the next one. Blank means 0.'],
  ['hold', 'Calendar hold', 'yes/no', 'Yes holds a reminder while a timed event of the default calendar is under way, until it ends. Blank means yes.'],
  ['title', 'Notification title', 'text', 'Title used when the wording leaves the title blank. Blank means CFA Review.'],
  ['dFirst', 'Docket starts first ask', 'yes/no', 'Yes sends the first ask once the Core item just before the morning study item is ticked in Docket. Blank means yes.'],
  ['dMorning', 'Docket morning study item', 'text', 'The morning study item, named as in Docket\'s Core setting or its Any time today list. A kept day ticks it.'],
  ['dLater', 'Docket later study item', 'text', 'The later study item, named as in Docket\'s Core setting or its Any time today list. A day with the minimum met ticks it. Blank means none.'],
  ['dTicks', 'Docket ticks', 'yes/no', 'Yes sets the study ticks in Docket when sessions are logged. Blank means yes.']
];
var REMIND_SCRIPT_ROWS_ = [['Status', 'Written by the script.'], ['Docket link', 'Written by the script: linked, not linked, or the last problem.']];
var REMIND_WORD_NOTE_ = 'Slot 1 is the first ask. Last is the last call. Any is used by a slot that has no row of its own.';
/** The only wording kept in code: neutral fallbacks used when neither the plan nor the Reminder Wording tab has text. */
var REMIND_FALLBACK_ = {
  title: 'CFA Review',
  notKept: 'No session logged today.\nOwed today: {owed} of {min}.\nStreak: {streak} days.',
  kept: 'Today is kept.\nStill owed: {owed} of {min}.\nPile: {pile}.',
  plain: 'No session logged today.'
};
var RLOG_ = { date: 0, slot: 1, role: 2, planned: 3, due: 4, status: 5, state: 6, tries: 7, sent: 8, badge: 9, dev: 10, title: 11, body: 12, reason: 13, source: 14, upd: 15 };

/** H:MM or HH:MM, 00:00 to 23:59, as minutes since midnight; null when it is not a time. */
function remindMin_(v) {
  var m = /^(\d{1,2}):(\d{2})$/.exec(s_(v));
  if (!m) return null;
  var h = Number(m[1]), n = Number(m[2]);
  return h > 23 || n > 59 ? null : h * 60 + n;
}
function remindClock_(min) { return ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + (min % 60)).slice(-2); }
function remindYn_(v, dflt) {
  var t = s_(v).toLowerCase();
  return t === 'yes' || t === 'y' ? true : (t === 'no' || t === 'n' ? false : dflt);
}
function remindLabel_(key) { var l = ''; REMIND_SET_.forEach(function (r) { if (r[0] === key) l = r[1]; }); return l; }
function remindPush_(list, label) { if (list.indexOf(label) < 0) list.push(label); }

/**
 * The Value column of Reminder Settings, read by label (pure). Times are HH:MM text (the wrapper turns date cells into text first).
 * problems: labels of settings that cannot be used whatever the plan says; slotProblems: labels that matter only when no valid plan row set covers the day.
 */
function remindParse_(vals) {
  var by = {}, cfg = { problems: [], slotProblems: [], lastCall: null };
  (vals || []).forEach(function (r) { var l = s_(r[0]).toLowerCase(); if (l && !(l in by)) by[l] = r[1]; });
  function raw(key) { return by[remindLabel_(key).toLowerCase()]; }
  function time(key, list) {
    var m = remindMin_(raw(key));
    if (m === null) remindPush_(list, remindLabel_(key));
    return m;
  }
  cfg.on = paceYes_(raw('on'));
  cfg.start = time('start', cfg.problems);
  cfg.end = time('end', cfg.problems);
  if (cfg.start !== null && cfg.end !== null && cfg.start >= cfg.end) remindPush_(cfg.problems, remindLabel_('end'));
  var g = s_(raw('gap'));
  cfg.gap = g === '' ? 0 : (/^\d+$/.test(g) ? Number(g) : null);
  if (cfg.gap === null) { remindPush_(cfg.problems, remindLabel_('gap')); cfg.gap = 0; }
  cfg.hold = remindYn_(raw('hold'), true);
  cfg.dFirst = remindYn_(raw('dFirst'), true);
  cfg.dTicks = remindYn_(raw('dTicks'), true);
  cfg.title = s_(raw('title'));
  cfg.dMorning = s_(raw('dMorning'));
  cfg.dLater = s_(raw('dLater'));
  cfg.first = time('first', cfg.slotProblems);
  var lm = s_(raw('lastMin'));
  cfg.lastMin = /^\d+$/.test(lm) && Number(lm) >= REMIND_EVERY_ ? Number(lm) : null;
  if (cfg.lastMin === null) remindPush_(cfg.slotProblems, remindLabel_('lastMin'));
  cfg.middle = [];
  var mt = s_(raw('middle'));
  if (mt !== '') mt.split(',').forEach(function (x) {
    var m = remindMin_(x);
    if (m === null) remindPush_(cfg.slotProblems, remindLabel_('middle')); else cfg.middle.push(m);
  });
  if (!cfg.problems.length && cfg.first !== null && cfg.lastMin !== null) {
    var last = cfg.end - cfg.lastMin, i;
    if (last <= cfg.start) remindPush_(cfg.slotProblems, remindLabel_('lastMin'));
    else {
      cfg.lastCall = last;
      if (cfg.first < cfg.start || cfg.first >= last) remindPush_(cfg.slotProblems, remindLabel_('first'));
      for (i = 0; i < cfg.middle.length; i++) {
        if (cfg.middle[i] <= (i ? cfg.middle[i - 1] : cfg.first) || cfg.middle[i] >= last) remindPush_(cfg.slotProblems, remindLabel_('middle'));
      }
      if (cfg.middle.length + 2 > 8) remindPush_(cfg.slotProblems, remindLabel_('middle'));
    }
  }
  return cfg;
}
/** The labels to show as "needs settings", given whether a valid plan row set covers the day. */
function remindIssues_(cfg, planOk) { return cfg.problems.concat(planOk ? [] : cfg.slotProblems); }

function remindPlanWhy_(cfg, mine) {
  var n = mine.length, seen = {}, list = [], i;
  if (cfg.start === null || cfg.end === null) return 'window not set';
  if (n < 2 || n > 8) return 'needs 2 to 8 slots';
  for (i = 0; i < n; i++) {
    var t = s_(mine[i].slot);
    if (!/^\d+$/.test(t)) return 'slot is not a whole number';
    if (seen[t]) return 'duplicate slot';
    seen[t] = true;
    list.push({ slot: Number(t), min: remindMin_(mine[i].time) });
  }
  list.sort(function (a, b) { return a.slot - b.slot; });
  for (i = 0; i < n; i++) if (list[i].slot !== i + 1) return 'slots are not 1 to n';
  for (i = 0; i < n; i++) if (list[i].min === null) return 'a time is not HH:MM';
  for (i = 1; i < n; i++) if (list[i].min <= list[i - 1].min) return 'times are not in order';
  for (i = 0; i < n; i++) if (list[i].min < cfg.start || list[i].min > cfg.end) return 'a time is outside the window';
  for (i = 0; i < n; i++) if (list[i].min > cfg.end - REMIND_EVERY_) return 'a time is too close to the window end';
  return '';
}
/** The day's slots (pure): the plan rows of that date when they form a valid set, else the settings plan. */
function remindDayPlan_(cfg, planRows, today) {
  var mine = (planRows || []).filter(function (r) { return day_(r.date) === today; }), res = { slots: [], source: 'settings', problem: '' };
  function fromSettings() {
    if (cfg.problems.length || cfg.slotProblems.length || cfg.first === null || cfg.lastCall === null) return [];
    var times = [cfg.first].concat(cfg.middle, [cfg.lastCall]);
    return times.map(function (m, i) { return { slot: i + 1, role: i === 0 ? 'first' : (i === times.length - 1 ? 'last' : 'middle'), planned: m }; });
  }
  if (!mine.length) { res.slots = fromSettings(); return res; }
  var why = remindPlanWhy_(cfg, mine);
  if (why) { res.slots = fromSettings(); res.problem = 'plan rejected: ' + why; return res; }
  var sorted = mine.map(function (r) { return { slot: Number(s_(r.slot)), planned: remindMin_(r.time) }; }).sort(function (a, b) { return a.slot - b.slot; });
  res.source = 'plan';
  res.slots = sorted.map(function (x, i) { return { slot: x.slot, role: i === 0 ? 'first' : (i === sorted.length - 1 ? 'last' : 'middle'), planned: x.planned }; });
  return res;
}

/* ---- wording ---- */

function remindNum_(v) { return v === null || v === undefined || v === '' || isNaN(Number(v)) ? '' : String(v); }
function remindRound_(v) { return remindNum_(v) === '' ? '' : String(Math.round(Number(v))); }
function remindGap_(v) {
  if (remindNum_(v) === '') return '';
  var r = Math.round(Number(v));
  return r >= 1 ? r + ' behind' : (r <= -1 ? (-r) + ' ahead' : 'on the line');
}
/** The placeholder values (pure). pn is the Pace Now block, x holds sessions, nextPack, reviews, left, end, slot, slots and today. */
function remindVars_(pn, x) {
  pn = pn || {}; x = x || {};
  var tOn = pn.targetOn === true && remindNum_(pn.targetToday) !== '', sess = Number(x.sessions) || 0, today = s_(x.today) || s_(pn.today);
  var next = '', nextN = 0;
  (Array.isArray(pn.pile) ? pn.pile : []).forEach(function (p) {
    var due = s_(p && p[1]);
    if (!due) return;
    if (!next || due < next) { next = due; nextN = 0; }
    if (due === next) nextN += Number(p[2]) || 0;
  });
  var eOn = pn.behindEarlier !== null && pn.behindEarlier !== undefined;
  return {
    owed: remindNum_(pn.owedToday), min: remindNum_(pn.minToday), target: tOn ? remindNum_(pn.targetToday) : '',
    targetLeft: tOn ? String(Math.max(0, Number(pn.targetToday) - sess)) : '', sessions: String(sess),
    streak: remindNum_(pn.streak), longest: remindNum_(pn.longestStreak), keptMonth: remindNum_(pn.keptThisMonth), pile: remindNum_(pn.pileTotal),
    pileNext: next, pileNextDays: next && today ? String(ymdDiff_(next, today)) : '', pileNextN: next ? String(nextN) : '',
    behindLater: remindRound_(pn.behindLater), behindEarlier: eOn ? remindRound_(pn.behindEarlier) : '',
    gapLater: remindGap_(pn.behindLater), gapEarlier: eOn ? remindGap_(pn.behindEarlier) : '',
    laterDays: remindNum_(pn.laterDaysLeft), earlierDays: remindNum_(pn.earlierDaysLeft),
    minRate: remindNum_(pn.minRate), targetRate: tOn ? remindNum_(pn.targetRate) : '',
    nextPack: s_(x.nextPack), reviews: remindNum_(x.reviews), left: remindNum_(x.left), end: s_(x.end), slot: remindNum_(x.slot), slots: remindNum_(x.slots)
  };
}
/** Fills {name} placeholders (pure). A line with a placeholder that renders blank is dropped. */
function remindText_(template, vars, cap) {
  var out = [];
  String(template === null || template === undefined ? '' : template).split(/\r\n|\r|\n/).forEach(function (line) {
    var blank = false, had = false;
    var t = line.replace(/\{([A-Za-z0-9_]+)\}/g, function (m, name) {
      had = true;
      var v = vars && Object.prototype.hasOwnProperty.call(vars, name) ? vars[name] : '';
      v = v === null || v === undefined ? '' : String(v);
      if (v === '') blank = true;
      return v;
    });
    if (!(had && blank)) out.push(t);
  });
  var text = out.join('\n').replace(/^\s+|\s+$/g, '');
  return cap ? text.slice(0, cap) : text;
}
function remindWordRow_(wording, key, state) {
  for (var i = 0; i < (wording || []).length; i++) {
    if (s_(wording[i].slot).toLowerCase() === key && s_(wording[i].state).toLowerCase() === state) return wording[i];
  }
  return null;
}
/**
 * The title and body templates for a slot (pure). state is kept, not kept or plain. Order, for title and body each:
 * the plan row of the day (planRow: notKeptTitle, notKeptBody, keptTitle, keptBody), the wording row of the slot (Last for the last call), the Any row, the code fallback.
 */
function remindPick_(slot, n, state, planRow, wording, cfg) {
  var out = { title: '', body: '' }, kept = state === 'kept';
  if (state !== 'plain') {
    var pr = planRow || {}, want = remindWordRow_(wording, slot === n ? 'last' : String(slot), kept ? 'kept' : 'not kept'), any = remindWordRow_(wording, 'any', kept ? 'kept' : 'not kept');
    var src = {
      title: [kept ? pr.keptTitle : pr.notKeptTitle, want && want.title, any && any.title],
      body: [kept ? pr.keptBody : pr.notKeptBody, want && want.body, any && any.body]
    };
    ['title', 'body'].forEach(function (f) {
      for (var i = 0; i < src[f].length; i++) if (s_(src[f][i]) !== '') { out[f] = s_(src[f][i]); break; }
    });
  }
  if (out.title === '') out.title = s_(cfg && cfg.title) || REMIND_FALLBACK_.title;
  if (out.body === '') out.body = state === 'plain' ? REMIND_FALLBACK_.plain : (kept ? REMIND_FALLBACK_.kept : REMIND_FALLBACK_.notKept);
  return out;
}

/* ---- tabs ---- */

function remindSetRead_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tzs = ss.getSpreadsheetTimeZone(), sh = sheet_(REMIND_T_.set);
  var v = sh.getRange(1, 1, Math.max(1, Math.min(40, sh.getMaxRows())), 3).getValues(), rowOf = {}, vals = [];
  v.forEach(function (r, i) {
    var l = s_(r[0]).toLowerCase(), x = r[1];
    if (l && !(l in rowOf)) rowOf[l] = i + 1;
    vals.push([r[0], isDate_(x) ? Utilities.formatDate(x, tzs, 'HH:mm') : x]);
  });
  function cell(l) { return rowOf[l] ? s_(v[rowOf[l] - 1][1]) : ''; }
  return { cfg: remindParse_(vals), rowOf: rowOf, status: cell('status'), link: cell('docket link') };
}
function remindPutText_(sh, row, col, text) {
  var cell = sh.getRange(row, col);
  cell.setNumberFormat('@'); cell.setValue(safe_(text));
}
/** Makes the five reminder tabs with headers, setting labels with their notes, and the wording rows. Existing values are never overwritten. */
function ensureRemindTabs_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [[REMIND_T_.set, ['Setting', 'Value', 'Note']], [REMIND_T_.word, REMIND_WORD_HEAD_], [REMIND_T_.plan, REMIND_PLAN_HEAD_], [REMIND_T_.log, REMIND_LOG_HEAD_], [REMIND_T_.dock, REMIND_DOCK_HEAD_]].forEach(function (t) {
    if (!ss.getSheetByName(t[0])) ss.insertSheet(t[0]).setFrozenRows(1);
    ensureHead_(t[0], t[1]);
  });
  var set = sheet_(REMIND_T_.set), col = set.getRange(1, 1, Math.max(1, Math.min(40, set.getMaxRows())), 3).getValues(), seen = {}, free = [];
  col.forEach(function (r, j) { var l = s_(r[0]).toLowerCase(); if (l) seen[l] = j + 1; else if (j > 0) free.push(j + 1); });
  REMIND_SET_.map(function (r) { return [r[1], r[3]]; }).concat(REMIND_SCRIPT_ROWS_).forEach(function (r) {
    var row = seen[r[0].toLowerCase()];
    if (!row) { row = free.shift(); if (!row) return; set.getRange(row, 1).setValue(r[0]); }
    if (!s_(col[row - 1] ? col[row - 1][2] : '')) set.getRange(row, 3).setValue(r[1]);
  });
  var wh = sheet_(REMIND_T_.word), last = wh.getLastRow(), have = {}, add = [];
  if (last >= 2) wh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) { have[s_(r[0]).toLowerCase() + '|' + s_(r[1]).toLowerCase()] = true; });
  ['1', '2', '3', '4', 'Last', 'Any'].forEach(function (slot) {
    ['Not kept', 'Kept'].forEach(function (st) {
      if (!have[slot.toLowerCase() + '|' + st.toLowerCase()]) add.push([slot, st, '', '', last < 2 && !add.length ? REMIND_WORD_NOTE_ : '']);
    });
  });
  if (add.length) {
    var at = Math.max(last, 1) + 1, rng = wh.getRange(at, 1, add.length, REMIND_WORD_HEAD_.length);
    if (wh.getMaxRows() < at + add.length - 1) wh.insertRowsAfter(wh.getMaxRows(), at + add.length - 1 - wh.getMaxRows());
    rng.setNumberFormat('@'); rng.setValues(add);
  }
}

/* ---------- reminders: decision ---------- */

/**
 * What one timer run does with today's rows (pure; no Apps Script calls). The rules run in order and stop at the first that returns.
 *   inp = { now, cfg: { on, start, end, gap, hold }, rows: [{ slot, role, planned, due, status, tries }], pace: { usable, done, kept, owed, keptByLog },
 *           docketSeen: minute or null, busy: undefined (calendar not read), null (free), a minute (busy until) or 'unreadable' }
 * Returns { send: null or { slot, state, reason }, updates: [{ slot, status, due, reason }], needLedger, needCalendar, pollDocket }.
 */
function remindDecide_(inp) {
  var cfg = inp.cfg, now = inp.now, pace = inp.pace || {}, upd = [], busy = inp.busy;
  var rows = (inp.rows || []).map(function (r) { return { slot: r.slot, role: r.role, planned: r.planned, due: r.due === undefined ? null : r.due, status: r.status, tries: r.tries || 0 }; });
  function open(r) { return r.status === 'planned' || r.status === 'held' || (r.status === 'failed' && r.tries < 3); }
  function dueOf(r) { return r.due === null ? r.planned : r.due; }
  function change(r, status, due, reason) {
    var u = { slot: r.slot, reason: reason };
    if (status) { r.status = status; u.status = status; }
    if (due !== null && due !== undefined) { r.due = due; u.due = due; }
    upd.push(u);
  }
  function closeAll(status, reason) { rows.forEach(function (r) { if (open(r)) change(r, status, null, reason); }); }
  function result(send, needLedger, needCalendar) {
    var r1 = rows[0];
    return { send: send, updates: upd, needLedger: !!needLedger, needCalendar: !!needCalendar,
      pollDocket: !!(cfg.on && now >= cfg.start && r1 && r1.status === 'planned' && now < dueOf(r1)) };
  }
  if (!cfg.on) return result(null);                                                         // R0
  if (now < cfg.start) return result(null);                                                 // R1
  var r1 = rows[0];                                                                          // R2
  if (inp.docketSeen !== null && inp.docketSeen !== undefined && r1 && r1.status === 'planned' && r1.due === null && Math.max(inp.docketSeen, cfg.start) < r1.planned) {
    change(r1, null, Math.max(inp.docketSeen, cfg.start), 'Docket tick seen at ' + remindClock_(inp.docketSeen));
  }
  if (now >= cfg.end) { closeAll('missed', 'window closed'); return result(null); }        // R3
  if (pace.done) { closeAll('cancelled', 'no packs left'); return result(null); }          // R4
  if (pace.usable && pace.kept && pace.owed <= 0) { closeAll('cancelled', 'minimum met'); return result(null); }
  var cands = rows.filter(function (r) { return open(r) && dueOf(r) <= now; });             // R5
  if (!cands.length) return result(null);
  var c = cands[cands.length - 1];                                                           // R6
  cands.forEach(function (r) { if (r !== c) change(r, 'merged', null, 'merged into slot ' + c.slot); });
  var next = null;                                                                           // R7
  rows.forEach(function (r) { if (r.slot === c.slot + 1) next = r; });
  if (c.role !== 'last' && next && open(next) && next.planned - now < cfg.gap) { change(c, 'merged', null, 'next slot within gap'); return result(null, true); }
  var carry = '';                                                                            // R8
  if (c.role !== 'last' && cfg.hold) {
    if (busy === undefined) return result(null, true, true);
    if (typeof busy === 'number' && busy > now) {
      // An event that runs past the window end holds the reminder until the window closes it (a due of 24 hours would not read back as a time).
      change(c, 'held', Math.min(busy, cfg.end), 'calendar event until ' + remindClock_(Math.min(busy, cfg.end)));
      return result(null, true);
    }
    if (busy === 'unreadable') carry = 'calendar unreadable; sent on time';
  }
  if (!pace.usable) {                                                                        // R9
    if (pace.keptByLog) { change(c, 'skipped', null, 'pace figures unavailable'); return result(null, true); }
    return result({ slot: c.slot, state: 'plain', reason: carry }, true);
  }
  return result({ slot: c.slot, state: pace.kept ? 'kept' : 'not kept', reason: carry }, true); // R10
}

/* ---------- reminders: sending and timer ---------- */

/** Writes text into the Value cell of the Reminder Settings row with that label (Status or Docket link), only when it differs. */
function remindSetStatus_(label, text) {
  var sh = sheet_(REMIND_T_.set), v = sh.getRange(1, 1, Math.max(1, Math.min(40, sh.getMaxRows())), 3).getValues(), want = s_(label).toLowerCase(), i;
  for (i = 1; i < v.length; i++) {
    if (s_(v[i][0]).toLowerCase() === want) {
      if (s_(v[i][1]) !== s_(safe_(text))) remindPutText_(sh, i + 1, 2, text);
      return true;
    }
  }
  return false;
}
function remindStatus_(R, text) {
  R.statusText = text + (R.tzDiff ? ' - time zones differ' : '');
  if (R.dry || R.set.status === R.statusText) return;
  remindSetStatus_('Status', R.statusText);
  R.set.status = R.statusText;
}
function remindContext_(dry) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), tzs = ss.getSpreadsheetTimeZone(), now = new Date(), set = remindSetRead_();
  return { dry: !!dry, tzs: tzs, tzDiff: tzs !== tz_(), now: now, nowMs: now.getTime(), today: Utilities.formatDate(now, tzs, 'yyyy-MM-dd'),
    nowMin: remindMin_(Utilities.formatDate(now, tzs, 'HH:mm')), cfg: set.cfg, set: set, busy: undefined, planRows: null, poll: false, seenMin: null, log: [], statusText: '', decision: null, pb: null, sent: null };
}
function remindLast_(word) {
  try { PropertiesService.getScriptProperties().setProperty('REMIND_LAST', nowText_() + ' ' + word); } catch (err) { /* the property store is out of reach */ }
}

/* ---- the log ---- */

function remindLogRead_() {
  var sh = sheet_(REMIND_T_.log), last = sh.getLastRow();
  if (last < 2) return [];
  var from = Math.max(2, last - 39);
  return sh.getRange(from, 1, last - from + 1, REMIND_LOG_HEAD_.length).getValues().map(function (r, i) {
    return { row: from + i, dirty: false, v: r.map(function (x, j) { return j === 0 ? day_(x) : (j === RLOG_.sent || j === RLOG_.upd ? stamp_(x) : s_(x)); }) };
  });
}
function remindOpenRow_(r) { var st = r.v[RLOG_.status]; return st === 'planned' || st === 'held' || (st === 'failed' && (Number(r.v[RLOG_.tries]) || 0) < 3); }
function remindRowIn_(r) {
  return { slot: Number(r.v[RLOG_.slot]), role: r.v[RLOG_.role], planned: remindMin_(r.v[RLOG_.planned]), due: r.v[RLOG_.due] === '' ? null : remindMin_(r.v[RLOG_.due]),
    status: r.v[RLOG_.status], tries: Number(r.v[RLOG_.tries]) || 0 };
}
function remindApply_(r, u) {
  if (u.status) r.v[RLOG_.status] = u.status;
  if (u.due !== undefined && u.due !== null) r.v[RLOG_.due] = remindClock_(u.due);
  if (u.reason !== undefined) r.v[RLOG_.reason] = u.reason;
  r.dirty = true;
}
/** Writes every changed row (one write each) and appends the new ones (one write for all). Nothing in a dry run. */
function remindFlush_(R) {
  if (R.dry) return;
  var sh = sheet_(REMIND_T_.log), stamp = nowText_(), fresh = [], g;
  R.log.forEach(function (r) {
    if (!r.dirty) return;
    r.v[RLOG_.upd] = stamp;
    if (r.row === null) { fresh.push(r); return; }
    g = sh.getRange(r.row, 1, 1, REMIND_LOG_HEAD_.length);
    g.setNumberFormat('@'); g.setValues([r.v.map(safe_)]);
    r.dirty = false;
  });
  if (fresh.length) {
    var at = sh.getLastRow() + 1;
    paceFit_(sh, at + fresh.length - 1);
    g = sh.getRange(at, 1, fresh.length, REMIND_LOG_HEAD_.length);
    g.setNumberFormat('@'); g.setValues(fresh.map(function (r) { return r.v.map(safe_); }));
    fresh.forEach(function (r, i) { r.row = at + i; r.dirty = false; });
  }
}
function remindPlanRows_(R) {
  if (R.planRows) return R.planRows;
  var sh = sheet_(REMIND_T_.plan), last = sh.getLastRow(), out = [];
  if (last >= 2) {
    var from = Math.max(2, last - 299);
    sh.getRange(from, 1, last - from + 1, REMIND_PLAN_HEAD_.length).getValues().forEach(function (r) {
      out.push({ date: day_(r[0]), slot: s_(r[1]), time: isDate_(r[2]) ? Utilities.formatDate(r[2], R.tzs, 'HH:mm') : s_(r[2]),
        notKeptTitle: s_(r[3]), notKeptBody: s_(r[4]), keptTitle: s_(r[5]), keptBody: s_(r[6]) });
    });
  }
  R.planRows = out;
  return out;
}
function remindWording_() {
  var sh = sheet_(REMIND_T_.word), last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, Math.min(last - 1, 60), 4).getValues().map(function (r) { return { slot: s_(r[0]), state: s_(r[1]), title: s_(r[2]), body: s_(r[3]) }; });
}

/* ---- the calendar ---- */

/** Minute of today until which a timed event of the default calendar is under way, null when none, 'unreadable' on any error. Titles are never read. */
function remindBusy_(R) {
  try {
    var best = null;
    CalendarApp.getDefaultCalendar().getEvents(new Date(R.nowMs), new Date(R.nowMs + 60000)).forEach(function (e) {
      if (e.isAllDayEvent() || e.getMyStatus() === CalendarApp.GuestStatus.NO) return;
      var from = e.getStartTime().getTime(), end = e.getEndTime(), m;
      if (!(from <= R.nowMs && R.nowMs < end.getTime())) return;
      m = Utilities.formatDate(end, R.tzs, 'yyyy-MM-dd') > R.today ? 1440 : remindMin_(Utilities.formatDate(end, R.tzs, 'HH:mm'));
      if (best === null || m > best) best = m;
    });
    return best;
  } catch (err) { return 'unreadable'; }
}

/* ---- one pass over today's rows ---- */

/** The ledger's status without the suffix it gets when the sheet and script time zones differ. */
function remindPaceWord_(status) { return s_(status).replace(/ - time zones differ$/, ''); }
function remindPaceIn_(pb, R, withLog) {
  if (!pb) return { usable: false, done: false, kept: false, owed: 0, keptByLog: false };
  var word = remindPaceWord_(pb.status), usable = word === 'ok' && pb.today === R.today, done = word === 'done', byLog = false;
  if (withLog && !usable && !done) paceCol_(T_.log, 1).forEach(function (r) { if (day_(r[0]) === R.today) byLog = true; });
  return { usable: usable, done: done, kept: !pb.streakAtRisk, owed: pb.owedToday === null || pb.owedToday === undefined ? 0 : pb.owedToday, keptByLog: byLog };
}
function remindOkStatus_(R, mine) {
  if (mine.length) return 'on: ' + R.today + ', ' + mine.length + ' reminders, plan from ' + (mine[0].v[RLOG_.source] || 'settings');
  return R.nowMin < R.cfg.start ? 'on, window not open yet' : 'on, no reminders today';
}
/** Steps 2a to 2e of a run: close old rows, make today's rows, decide, ledger, calendar, apply, send. Returns a one-word result. */
function remindCycle_(R) {
  var cfg = R.cfg, today = R.today, L = remindLogRead_(), mine, plan, word = 'idle', pb = null, d, i;
  R.log = L;
  L.forEach(function (r) {
    if (r.v[RLOG_.status] === 'sending') remindApply_(r, { status: 'sent', reason: 'run ended during send' });
    else if (r.v[RLOG_.date] < today && remindOpenRow_(r)) remindApply_(r, { status: 'missed', reason: 'day ended' });
  });
  if (!cfg.on) { remindFlush_(R); remindStatus_(R, 'off'); return 'off'; }
  if (cfg.problems.length) { remindFlush_(R); remindStatus_(R, 'needs settings: ' + remindIssues_(cfg, false).join(', ')); return 'settings'; }
  mine = L.filter(function (r) { return r.v[RLOG_.date] === today; });
  if (!mine.length && (R.dry || cfg.slotProblems.length || (R.nowMin >= cfg.start && R.nowMin < cfg.end))) {
    plan = remindDayPlan_(cfg, remindPlanRows_(R), today);
    if (!plan.slots.length) { remindFlush_(R); remindStatus_(R, 'needs settings: ' + remindIssues_(cfg, false).join(', ')); return 'settings'; }
    if (R.dry || (R.nowMin >= cfg.start && R.nowMin < cfg.end)) {
      plan.slots.forEach(function (s) {
        var r = { row: null, dirty: true, v: [today, String(s.slot), s.role, remindClock_(s.planned), '', 'planned', '', '0', '', '', '', '', '', plan.problem, plan.source, ''] };
        L.push(r); mine.push(r);
      });
    }
  }
  remindStatus_(R, remindOkStatus_(R, mine));
  var inWin = mine.length && R.nowMin >= cfg.start && R.nowMin < cfg.end;
  function decide(withLog) {
    return remindDecide_({ now: R.nowMin, cfg: cfg, rows: mine.map(remindRowIn_), pace: remindPaceIn_(inWin ? pb : null, R, withLog), docketSeen: R.seenMin, busy: R.busy });
  }
  if (inWin) pb = paceBlock_();
  d = decide(false);
  if (inWin && (d.needLedger || ((remindPaceWord_(pb.status) === 'ok' || remindPaceWord_(pb.status) === 'done') && pb.today !== today))) {
    try { paceRun_(); } catch (err) { /* the ledger's own status shows the problem; the stored figures are used */ }
    pb = paceBlock_();
    d = decide(true);
  }
  if (d.needCalendar) { R.busy = remindBusy_(R); d = decide(true); }
  d.updates.forEach(function (u) {
    for (i = 0; i < mine.length; i++) if (Number(mine[i].v[RLOG_.slot]) === u.slot) remindApply_(mine[i], u);
  });
  R.poll = d.pollDocket; R.decision = d; R.pb = pb;
  remindFlush_(R);
  if (d.updates.length) word = 'changed';
  if (d.send) {
    for (i = 0; i < mine.length; i++) if (Number(mine[i].v[RLOG_.slot]) === d.send.slot) word = remindSend_(R, mine[i], d.send, pb, mine.length);
  }
  return word;
}

/* ---- text and sending ---- */

/** Title, body, badge and url for a slot. Reads the figures the placeholders need and the wording tabs. */
function remindCompose_(R, row, slot, state, pb, n) {
  var cfg = R.cfg, nextPack = '', reviews = 0, sessions = null, planRow = null;
  try { var st = state_(); nextPack = st.stepA === 'done' ? '' : st.laneA; } catch (e1) { nextPack = ''; }
  try { rows_(T_.prog, 8).forEach(function (r) {
    var s = s_(r[3]).toLowerCase(), due = day_(r[7]);
    if ((s === 'learned' || s === 'parked') && due && due <= R.today) reviews++;
  }); } catch (e2) { reviews = 0; }
  try { sessions = boardSessionsToday_(R.today); } catch (e3) { sessions = null; }
  var vars = remindVars_(pb, { sessions: sessions, nextPack: nextPack, reviews: reviews, left: cfg.end - R.nowMin, end: remindClock_(cfg.end), slot: slot, slots: n, today: R.today });
  if (row && row.v[RLOG_.source] === 'plan') {
    R.planRows = null;
    remindPlanRows_(R).forEach(function (p) { if (p.date === R.today && Number(p.slot) === slot) planRow = p; });
  }
  var pick = remindPick_(slot, n, state, planRow, remindWording_(), cfg);
  var owed = pb && pb.owedToday !== null && pb.owedToday !== undefined ? Number(pb.owedToday) || 0 : 0;
  return {
    title: remindText_(pick.title, vars, 100) || cfg.title || REMIND_FALLBACK_.title, body: remindText_(pick.body, vars, 300),
    badge: state === 'plain' ? null : Math.max(0, Math.min(999, Math.round(owed))), url: nextPack === '' && reviews > 0 ? './?open=reviews' : './?open=start'
  };
}
function remindPayload_(c, today, slot) {
  var p = { title: c.title, body: c.body, url: c.url, tag: 'cfa-remind' };
  if (c.badge !== null) p.badge = c.badge;
  p.day = today; p.slot = slot;
  return p;
}
/** Claims the row, pushes to at most ten devices and records the outcome. A row is claimed (and flushed) before any push, so it is sent at most once. */
function remindSend_(R, row, send, pb, n) {
  var c = remindCompose_(R, row, send.slot, send.state, pb, n);
  if (R.dry) { R.sent = c; R.sent.devices = devices_().length; return 'would send'; }
  var tries = (Number(row.v[RLOG_.tries]) || 0) + 1;
  row.v[RLOG_.status] = 'sending'; row.v[RLOG_.tries] = String(tries); row.v[RLOG_.sent] = nowText_(); row.v[RLOG_.state] = send.state;
  row.v[RLOG_.title] = c.title; row.v[RLOG_.body] = c.body; row.v[RLOG_.badge] = c.badge === null ? '' : String(c.badge);
  if (send.reason) row.v[RLOG_.reason] = send.reason;
  row.dirty = true;
  remindFlush_(R);
  SpreadsheetApp.flush();
  var devs = devices_().slice(0, 10), ok = 0, payload = remindPayload_(c, R.today, send.slot);
  if (!devs.length) {
    row.v[RLOG_.status] = 'skipped'; row.v[RLOG_.reason] = 'no device';
  } else {
    devs.forEach(function (dv) {
      try { var r = sendPush_(dv, payload); if (r.status >= 200 && r.status <= 299) ok++; }
      catch (err) { try { noteSent_(dv.endpoint, -1); } catch (err2) { /* the device row is out of reach */ } }
    });
    row.v[RLOG_.dev] = ok + ' of ' + devs.length + ' accepted';
    if (ok > 0) row.v[RLOG_.status] = 'sent';
    else if (tries >= 3) { row.v[RLOG_.status] = 'missed'; row.v[RLOG_.reason] = 'push failed 3 times'; }
    else row.v[RLOG_.status] = 'failed';
  }
  row.dirty = true;
  remindFlush_(R);
  return row.v[RLOG_.status] === 'sent' ? 'sent' : row.v[RLOG_.status];
}

/* ---- the timer ---- */

function remindNowMin_() { return remindMin_(Utilities.formatDate(new Date(), SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'HH:mm')); }
/** The timer handler. Never throws. Phase 1 (locked): rows, ledger, calendar, send, Docket plan. Phase 2 (unlocked): one Docket call. Phase 3 (locked): record it. */
function remindTick() {
  var t0 = Date.now(), lock = LockService.getScriptLock(), held = false, R = null, word = 'idle', plan = null, job = null, result = null, rec = null;
  VAPID_MEMO_ = {};
  try {
    try { lock.waitLock(10000); held = true; } catch (errLock) { return; }
    R = remindContext_(false);
    R.seenMin = docketLinked_() ? docketSeenMinute_(R.today) : null;
    if (!docketLinked_()) docketStatus_('not linked');
    word = remindCycle_(R);
    if (R.cfg.on && !R.cfg.problems.length && docketLinked_()) plan = docketPlan_(R.cfg, R.today);
    lock.releaseLock(); held = false;
    if (plan && plan.allowed && Date.now() - t0 < 90000) job = plan.job || (R.poll && R.cfg.dFirst && remindPollUseful_(R) ? { kind: 'read' } : null);
    if (job) {
      try {
        result = docketCall_(job);
        lock.waitLock(10000); held = true;
        rec = docketRecord_(job, result, R.cfg, R.today, remindNowMin_());
        if (rec && rec.seenNow) {
          var now = new Date();
          R.now = now; R.nowMs = now.getTime(); R.nowMin = remindNowMin_(); R.seenMin = docketSeenMinute_(R.today);
          word = remindCycle_(R) || word;
        }
      } catch (errDocket) {
        try { remindSetStatus_('Docket link', detail_(errDocket && errDocket.message ? errDocket.message : errDocket)); } catch (errLink) { /* the settings tab is out of reach */ }
      }
    }
    remindLast_(word);
  } catch (err) {
    try { remindSetStatus_('Status', 'error: ' + detail_(err && err.message ? err.message : err)); } catch (err2) { /* the status cell is out of reach too */ }
    remindLast_('error');
  } finally {
    if (held) { try { lock.releaseLock(); } catch (err3) { /* already released */ } }
    VAPID_MEMO_ = null;
  }
}
/** False when today's resolved codes (for the current item names) have no item before the morning one: no read could bring the first ask earlier. */
function remindPollUseful_(R) {
  try {
    var c = JSON.parse(PropertiesService.getScriptProperties().getProperty('DOCKET_CODES') || 'null');
    if (!c || c.prev || c.names !== docketNameKey_(R.cfg)) return true;
    return Utilities.formatDate(new Date(Number(c.at) || 0), R.tzs, 'yyyy-MM-dd') !== R.today;
  } catch (err) { return true; }
}
function remindDropTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'remindTick') ScriptApp.deleteTrigger(t); });
}
function remindEsc_(t) { return s_(t).replace(/[<>&"]/g, ''); }
function remindStartFromMenu() {
  ensureRemindTabs_();
  remindDropTriggers_();
  ScriptApp.newTrigger('remindTick').timeBased().everyMinutes(REMIND_EVERY_).create();
  dialog_('Reminder timer', '<p>The timer is on and runs every ' + REMIND_EVERY_ + ' minutes.</p><p>Status: ' + remindEsc_(remindSetRead_().status || 'not run yet') + '</p>');
}
function remindStopFromMenu() {
  remindDropTriggers_();
  dialog_('Reminder timer', '<p>The timer is off. Nothing more is sent until it is started again.</p>');
}

/* ---- the dry run ---- */

/** What the next run would do, without sending, writing a log row, calling Docket or changing a property. The ledger is refreshed, as Update pace does. */
function remindPreview_() {
  var R = remindContext_(true), word, pb, d, slot = 1, state = 'plain', c = null, n;
  R.seenMin = docketLinked_() ? docketSeenMinute_(R.today) : null;
  word = remindCycle_(R);
  var rows = R.log.filter(function (r) { return r.v[RLOG_.date] === R.today; });
  n = rows.length;
  if (R.cfg.hold && R.busy === undefined && !R.cfg.problems.length && R.cfg.on) R.busy = remindBusy_(R);
  d = R.decision;
  if (R.sent) c = R.sent;
  else if (n && !R.cfg.problems.length) {
    pb = R.pb || paceBlock_();
    rows.forEach(function (r) { if (remindOpenRow_(r) && slot === 1 && !r.slotPicked) { slot = Number(r.v[RLOG_.slot]); r.slotPicked = true; } });
    state = remindPaceWord_(pb.status) === 'ok' && pb.today === R.today ? (pb.streakAtRisk ? 'not kept' : 'kept') : 'plain';
    c = remindCompose_(R, rows[0], slot, state, pb, n);
  }
  return {
    status: R.statusText, today: R.today, now: remindClock_(R.nowMin), source: rows.length ? rows[0].v[RLOG_.source] : '',
    rows: rows.map(function (r) { return { slot: Number(r.v[RLOG_.slot]), role: r.v[RLOG_.role], planned: r.v[RLOG_.planned], due: r.v[RLOG_.due], status: r.v[RLOG_.status] }; }),
    decision: d ? { send: d.send ? { slot: d.send.slot, state: d.send.state } : null, updates: d.updates, word: word } : { send: null, updates: [], word: word },
    title: c ? c.title : '', body: c ? c.body : '', badge: c ? c.badge : null, url: c ? c.url : '', devices: devices_().length,
    docket: docketLinked_() ? docketPreview_(R.today) : { linked: false, seenAt: '', codes: 'absent' },
    calendar: R.busy === undefined ? 'not read' : (R.busy === null ? 'free' : (R.busy === 'unreadable' ? 'unreadable' : 'busy until ' + remindClock_(R.busy))),
    last: s_(PropertiesService.getScriptProperties().getProperty('REMIND_LAST'))
  };
}
function remindPreviewFromMenu() {
  var lock = LockService.getScriptLock(), p;
  try { lock.waitLock(15000); } catch (err) { dialog_('Busy', '<p>The sheet is busy, try again.</p>'); return; }
  try { p = remindPreview_(); } catch (err3) { dialog_('Reminders', '<p>' + remindEsc_(err3 && err3.message ? err3.message : err3) + '</p>'); return; } finally { lock.releaseLock(); }
  var html = '<p>Status: ' + remindEsc_(p.status) + '. Now ' + p.now + ', plan from ' + remindEsc_(p.source || 'none') + '.</p><ul>';
  p.rows.forEach(function (r) { html += '<li>Slot ' + r.slot + ' (' + r.role + '): ' + r.planned + (r.due ? ' due ' + r.due : '') + ', ' + r.status + '</li>'; });
  html += '</ul><p>' + (p.decision.send ? 'Would send slot ' + p.decision.send.slot + ' now.' : 'Nothing would be sent now.') + '</p>';
  if (p.title || p.body) html += '<p><b>' + remindEsc_(p.title) + '</b><br>' + remindEsc_(p.body).replace(/\n/g, '<br>') + '</p>';
  html += '<p>Devices: ' + p.devices + '. Calendar: ' + remindEsc_(p.calendar) + '. Docket: ' + (p.docket.linked ? 'linked' : 'not linked') + '.</p>';
  dialog_('Reminders', html);
}

/* ---------- reminders: Docket link ---------- */

// The address and the key of Docket's web app live only in the script properties DOCKET_URL and DOCKET_KEY. They are never written to a cell,
// never returned by an action, and never put in a message or a log line. Docket's own script is not changed: its one data action (sync) serves both jobs.
var DOCKET_SLOW_MS_ = 30000;
var DOCKET_BACKOFF_MS_ = 1800000;
var DOCKET_BUSY_MS_ = 120000;
var DOCKET_TRIES_ = 5;
var DOCKET_LOG_ROWS_ = 20;

function docketProp_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function docketJson_(k) { try { var o = JSON.parse(docketProp_(k) || 'null'); return o && typeof o === 'object' ? o : null; } catch (err) { return null; } }
function docketLinked_() { return !!(docketProp_('DOCKET_URL') && docketProp_('DOCKET_KEY')); }
/** The text for a message or a cell: addresses and long tokens masked, and the stored address and key removed whatever they look like. */
function docketClean_(t) {
  var x = s_(t), url = docketProp_('DOCKET_URL'), key = docketProp_('DOCKET_KEY');
  if (url) x = x.split(url).join('[address]');
  if (key) x = x.split(key).join('[key]');
  return detail_(x);
}
function docketStatus_(text) { try { remindSetStatus_('Docket link', text); } catch (err) { /* the settings tab is not there yet */ } }
function docketClock_(min) { return ('0' + Math.floor(min / 60)).slice(-2) + ':' + ('0' + (min % 60)).slice(-2); }
function docketNameKey_(cfg) { return s_(cfg.dMorning).toLowerCase() + '|' + s_(cfg.dLater).toLowerCase(); }

/** Today's state of the calls. A new date starts the day's counters again; the back-off and the busy mark carry over. */
function docketState_(today) {
  var st = docketJson_('DOCKET_STATE') || {};
  var out = { date: s_(st.date), calls: Number(st.calls) || 0, ms: Number(st.ms) || 0, fails: Number(st.fails) || 0, backoffUntil: Number(st.backoffUntil) || 0, busyAt: Number(st.busyAt) || 0 };
  if (out.date !== today) { out.date = today; out.calls = 0; out.ms = 0; }
  return out;
}
function docketSaveState_(st) { PropertiesService.getScriptProperties().setProperty('DOCKET_STATE', JSON.stringify(st)); }

/** The minute of the day at which the item before the morning item was first seen ticked today, or null. */
function docketSeenMinute_(today) {
  var v = s_(docketProp_('DOCKET_SEEN'));
  if (v.slice(0, 10) !== today) return null;
  var p = v.slice(11).split(':'), h = Number(p[0]), m = Number(p[1]);
  return isNaN(h) || isNaN(m) ? null : h * 60 + m;
}
function docketPreview_(today) {
  var seen = docketSeenMinute_(today), codes = docketJson_('DOCKET_CODES');
  return { linked: docketLinked_(), seenAt: seen === null ? '' : docketClock_(seen), codes: codes ? 'present' : 'absent' };
}

/** Pure: finds the two study items in Docket's lists. Core is searched first (name, or name @ place), then Any time. prev is the Core item just before the morning item. */
function docketResolve_(settings, morning, later) {
  var core = settings && Array.isArray(settings.core) ? settings.core : [], any = settings && Array.isArray(settings.anytime) ? settings.anytime : [];
  function find(name) {
    var n = s_(name).toLowerCase(), i;
    if (!n) return { code: '', list: '', index: -1 };
    for (i = 0; i < core.length; i++) {
      var t = s_(core[i] && core[i].t).toLowerCase(), pl = s_(core[i] && core[i].place).toLowerCase();
      if (t === n || (pl && t + ' @ ' + pl === n)) return { code: 'c' + i, list: 'core', index: i };
    }
    for (i = 0; i < any.length; i++) if (s_(any[i]).toLowerCase() === n) return { code: 'a' + i, list: 'any time', index: i };
    return { code: '', list: '', index: -1 };
  }
  var m = find(morning), l = find(later);
  return { morning: m, later: l, prev: m.list === 'core' && m.index > 0 ? 'c' + (m.index - 1) : '' };
}

function docketSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss.getSheetByName(REMIND_T_.dock)) { ss.insertSheet(REMIND_T_.dock).setFrozenRows(1); ensureHead_(REMIND_T_.dock, REMIND_DOCK_HEAD_); }
  return sheet_(REMIND_T_.dock);
}
/** The last rows of Docket Log: { r (sheet row), date, item, code, status, tries }. */
function docketLogRows_(sh) {
  var last = sh.getLastRow(), from = Math.max(2, last - DOCKET_LOG_ROWS_ + 1);
  if (last < 2) return [];
  return sh.getRange(from, 1, last - from + 1, REMIND_DOCK_HEAD_.length).getValues().map(function (v, i) {
    return { r: from + i, date: day_(v[0]), item: s_(v[1]), code: s_(v[2]), status: s_(v[3]), tries: Number(v[4]) || 0 };
  });
}
function docketPut_(sh, r, date, item, code, status, tries, note) {
  putRow_(sh, r, [date, item, code, status, tries, nowText_(), note], ['t', 't', 't', 't', 'n', 's', 't']);
}
/** The (date, item) pairs due for a tick: from the last 3 rows of Pace Days, today and the two days before. */
function docketDue_(cfg, today) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName(PACE_T_.days), out = [];
  if (!sh || (!cfg.dMorning && !cfg.dLater)) return out;
  var last = sh.getLastRow(), from = Math.max(2, last - 2), oldest = ymdAdd_(today, -2);
  if (last < 2) return out;
  sh.getRange(from, 1, last - from + 1, PACE_DAYS_HEAD_.length).getValues().forEach(function (v) {
    var date = day_(v[0]);
    if (!date || date < oldest || date > today || s_(v[10]).toLowerCase() !== 'yes') return;
    if (cfg.dMorning) out.push({ date: date, item: 'morning' });
    if (cfg.dLater && (Number(v[4]) || 0) >= (Number(v[1]) || 0)) out.push({ date: date, item: 'later' });
  });
  return out;
}

/**
 * Called under the lock. Adds a pending row for each tick that is due and has none, then picks the oldest date that has rows to send.
 * allowed: linked, not in back-off, under the day's caps, and no other call in progress. Reads at most Pace Days and Docket Log; writes only new rows.
 */
function docketPlan_(cfg, today) {
  var out = { job: null, allowed: false };
  if (!docketLinked_()) { docketStatus_('not linked'); return out; }
  var st = docketState_(today), now = Date.now();
  out.allowed = now >= st.backoffUntil && st.calls < DOCKET_MAX_CALLS_ && st.ms < DOCKET_MAX_MS_ && !(st.busyAt && now - st.busyAt < DOCKET_BUSY_MS_);
  var due = docketDue_(cfg, today);
  if (!due.length) return out;
  var sh = docketSheet_(), rows = docketLogRows_(sh), next = sh.getLastRow() + 1;
  due.forEach(function (d) {
    var have = rows.filter(function (x) { return x.date === d.date && x.item === d.item; });
    if (have.length) return;
    var row = { r: next, date: d.date, item: d.item, code: '', status: cfg.dTicks ? 'pending' : 'skipped', tries: 0 };
    docketPut_(sh, next, d.date, d.item, '', row.status, 0, cfg.dTicks ? '' : 'Docket ticks are off');
    next++; rows.push(row);
  });
  var codes = docketJson_('DOCKET_CODES'), changed = !codes || codes.names !== docketNameKey_(cfg), pick = '';
  var eligible = rows.filter(function (x) {
    return ((x.status === 'pending' || x.status === 'failed') && x.tries < DOCKET_TRIES_) || (x.status === 'not found' && changed);
  }).filter(function (x) { return due.some(function (d) { return d.date === x.date && d.item === x.item; }); });
  eligible.forEach(function (x) { if (!pick || x.date < pick) pick = x.date; });
  if (pick) out.job = { kind: 'tick', date: pick, items: eligible.filter(function (x) { return x.date === pick; }).map(function (x) { return { item: x.item }; }), names: { morning: cfg.dMorning, later: cfg.dLater } };
  return out;
}

/**
 * Called with no lock held. Makes at most one request. job is a tick job or { kind: 'read' }. Returns { ok, problem, ms, data, sent }.
 * sent holds the codes put in a tick request (null when the codes were not known and the request was a plain read). Writes no cell.
 */
function docketCall_(job) {
  var props = PropertiesService.getScriptProperties(), url = props.getProperty('DOCKET_URL'), key = props.getProperty('DOCKET_KEY');
  var res = { ok: false, problem: '', ms: 0, data: null, sent: null };
  if (!url || !key) { res.problem = 'not linked'; return res; }
  var body = { key: key, action: 'sync' };
  if (job && job.kind === 'tick') {
    var codes = docketJson_('DOCKET_CODES'), names = job.names || {}, fresh = codes && codes.names === s_(names.morning).toLowerCase() + '|' + s_(names.later).toLowerCase() && Date.now() - (Number(codes.at) || 0) < DOCKET_CODES_MS_;
    var sent = {}, ticks = [];
    (job.items || []).forEach(function (x) {
      var c = fresh ? s_(codes[x.item]) : '';
      if (c) { sent[x.item] = c; if (ticks.indexOf(c) < 0) ticks.push(c); }
    });
    if (ticks.length) { body.day = { date: job.date, ticks: ticks, stamp: '' }; res.sent = sent; }
  }
  var t0 = Date.now(), cur = docketJson_('DOCKET_STATE') || {};
  cur.busyAt = t0;
  docketSaveState_(cur);
  try {
    var resp = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true, followRedirects: true });
    var code = resp.getResponseCode(), reply = null;
    if (code !== 200) res.problem = 'Docket answered with status ' + code;
    else {
      try { reply = JSON.parse(resp.getContentText()); } catch (err) { reply = null; }
      if (!reply || typeof reply !== 'object') res.problem = 'Docket reply not understood';
      else if (!reply.ok) res.problem = reply.auth ? 'Docket refused the key' : (docketClean_(reply.error) || 'Docket refused the request');
      else if (!reply.data || !reply.data.day || !reply.data.settings || !Array.isArray(reply.data.settings.core)) res.problem = 'Docket script too old';
      else { res.ok = true; res.data = reply.data; }
    }
  } catch (err2) { res.problem = docketClean_(err2 && err2.message ? err2.message : err2) || 'Docket request failed'; }
  res.ms = Math.max(0, Date.now() - t0);
  var after = docketJson_('DOCKET_STATE') || {};
  after.busyAt = 0;
  docketSaveState_(after);
  return res;
}

/**
 * Called under the lock after docketCall_. Updates the counters and back-off, the saved codes, the first sighting of the item before the morning item,
 * the Docket Log rows of a tick job, and the Docket link status. Returns { seenNow }.
 */
function docketRecord_(job, result, cfg, today, nowMinute) {
  var out = { seenNow: false }, props = PropertiesService.getScriptProperties(), st = docketState_(today), now = Date.now();
  st.calls++; st.ms += Math.max(0, Number(result.ms) || 0); st.busyAt = 0;
  if (!result.ok || result.ms > DOCKET_SLOW_MS_) { st.fails++; if (st.fails >= 3) st.backoffUntil = now + DOCKET_BACKOFF_MS_; } else st.fails = 0;
  docketSaveState_(st);
  var sent = result.sent && typeof result.sent === 'object' ? result.sent : null, sh = null, rows = [];
  function logFor(item) {
    var hit = null;
    rows.forEach(function (x) { if (x.date === job.date && x.item === item) hit = x; });
    return hit;
  }
  if (job && job.kind === 'tick') { sh = docketSheet_(); rows = docketLogRows_(sh); }
  if (!result.ok) {
    docketStatus_(s_(result.problem) || 'Docket request failed');
    if (sh && sent) (job.items || []).forEach(function (x) {
      var row = logFor(x.item);
      if (row && sent[x.item]) docketPut_(sh, row.r, row.date, row.item, sent[x.item], 'failed', row.tries + 1, docketClean_(result.problem));
    });
    return out;
  }
  var data = result.data, found = docketResolve_(data.settings, cfg.dMorning, cfg.dLater), prev = found.prev;
  var codes = { at: now, prev: prev, morning: found.morning.code, later: found.later.code, version: s_(data.version), names: docketNameKey_(cfg) };
  props.setProperty('DOCKET_CODES', JSON.stringify(codes));
  var ticks = Array.isArray(data.day.ticks) ? data.day.ticks : [];
  if (cfg.dFirst && prev && s_(data.today) === today && ticks.indexOf(prev) >= 0 && docketSeenMinute_(today) === null) {
    props.setProperty('DOCKET_SEEN', today + ' ' + docketClock_(nowMinute));
    out.seenNow = true;
  }
  if (sh) (job.items || []).forEach(function (x) {
    var row = logFor(x.item), code = found[x.item].code;
    if (!row) return;
    if (!code) { docketPut_(sh, row.r, row.date, row.item, '', 'not found', row.tries, 'Name not in Docket lists'); return; }
    if (!sent || !sent[x.item]) {
      if (row.status === 'not found') docketPut_(sh, row.r, row.date, row.item, code, 'pending', row.tries, '');
      return;
    }
    if (sent[x.item] !== code) { docketPut_(sh, row.r, row.date, row.item, code, 'failed', row.tries + 1, 'Docket lists changed'); return; }
    if (job.date === s_(data.today) && ticks.indexOf(code) < 0) docketPut_(sh, row.r, row.date, row.item, code, 'failed', row.tries + 1, 'Docket did not keep the tick');
    else docketPut_(sh, row.r, row.date, row.item, code, 'set', row.tries + 1, '');
  });
  docketStatus_('linked');
  return out;
}

/* The link dialog and its three server functions (called from the dialog through google.script.run). */

function docketLinkFromMenu() {
  var html = '<div style="font:14px/1.5 sans-serif"><p><b id="st">' + (docketLinked_() ? 'Linked' : 'Not linked') + '</b></p>'
    + '<p>Paste the connection code that Docket shows (its menu, Show connection code).</p>'
    + '<input id="c" type="password" autocomplete="off" style="width:100%;box-sizing:border-box"><p id="m" style="min-height:3em"></p>'
    + '<button onclick="go(\'saveDocketLink\')">Save</button> <button onclick="go(\'testDocketLink\')">Test</button> <button onclick="go(\'clearDocketLink\')">Remove</button></div>'
    + '<script>function show(r){document.getElementById("m").textContent=r.message||"";if(r.linked!==undefined)document.getElementById("st").textContent=r.linked?"Linked":"Not linked";}'
    + 'function go(fn){var f=document.getElementById("c"),v=f.value;document.getElementById("m").textContent="Working...";'
    + 'var run=google.script.run.withSuccessHandler(function(r){if(fn==="saveDocketLink")f.value="";show(r);}).withFailureHandler(function(){show({message:"Something went wrong."});});'
    + 'if(fn==="saveDocketLink")run[fn](v);else run[fn]();}</script>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(460).setHeight(320), 'Docket link');
}
/** Stores the address and key from a connection code (address, #, key). Returns { ok, message, linked }; never the address or key. */
function saveDocketLink(code) {
  var t = s_(code), at = t.indexOf('#'), url = at < 0 ? '' : t.slice(0, at).trim(), key = at < 0 ? '' : t.slice(at + 1).trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{10,200}\/exec$/.test(url) || !/^[A-Za-z0-9]{16,128}$/.test(key)) return { ok: false, message: 'That is not a Docket connection code.', linked: docketLinked_() };
  var props = PropertiesService.getScriptProperties();
  props.setProperty('DOCKET_URL', url); props.setProperty('DOCKET_KEY', key);
  ['DOCKET_CODES', 'DOCKET_SEEN', 'DOCKET_STATE'].forEach(function (k) { props.deleteProperty(k); });
  docketStatus_('linked');
  return { ok: true, message: 'Saved. Use Test to check it.', linked: true };
}
/** Names of the two study items, read straight from the settings tab by label. */
function docketNames_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(REMIND_T_.set), by = {};
  if (sh) sh.getRange(1, 1, Math.max(1, Math.min(40, sh.getMaxRows())), 2).getValues().forEach(function (r) { var l = s_(r[0]).toLowerCase(); if (l && !(l in by)) by[l] = s_(r[1]); });
  return { morning: by[remindLabel_('dMorning').toLowerCase()] || '', later: by[remindLabel_('dLater').toLowerCase()] || '' };
}
/** One read of Docket. Reports the version, whether the day and the Core list came back, and where each study item was found. No codes, no names. */
function testDocketLink() {
  if (!docketLinked_()) return { ok: false, message: 'Not linked.', linked: false };
  var r = docketCall_({ kind: 'read' });
  if (!r.ok) { docketStatus_(s_(r.problem)); return { ok: false, message: s_(r.problem) + '.', linked: true }; }
  var n = docketNames_(), f = docketResolve_(r.data.settings, n.morning, n.later);
  function where(x, name) { return !name ? 'no name set' : (x.code ? 'found in ' + x.list : 'not found'); }
  var prev = !n.morning || !f.morning.code ? 'unknown' : (f.prev ? 'found' : (f.morning.list === 'core' ? 'none, the morning item is first' : 'none, the morning item is not in core'));
  docketStatus_('linked');
  return { ok: true, linked: true, message: 'Docket version ' + (docketClean_(r.data.version) || 'unknown') + '. Day came back: yes. Core list came back: yes. Morning item: ' + where(f.morning, n.morning)
    + '. Item before it: ' + prev + '. Later item: ' + where(f.later, n.later) + '.' };
}
function clearDocketLink() {
  var props = PropertiesService.getScriptProperties();
  ['DOCKET_URL', 'DOCKET_KEY', 'DOCKET_CODES', 'DOCKET_SEEN', 'DOCKET_STATE'].forEach(function (k) { props.deleteProperty(k); });
  docketStatus_('not linked');
  return { ok: true, message: 'Removed.', linked: false };
}
