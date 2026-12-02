/** @OnlyCurrentDoc */
/**
 * CFA Review back end. Paste this file into the Apps Script project of the CFA study sheet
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
 * No names, links or content live in this file. The key lives in the script properties.
 */
var VERSION_ = '1.0.2';
var MAX_BODY_ = 400000;
var T_ = { state: 'Lesson State', packs: 'Lesson Packs', prog: 'Lesson Progress', log: 'Lesson Log', quiz: 'Lesson Quizzes', cheat: 'Lesson Cheat Sheet' };
var PACK_HEAD_ = ['ID', 'Seq', 'Use', 'Text (teach card or question)', 'A', 'B', 'C', 'Answer', 'Why', 'Source', 'Why A', 'Why B', 'Why C'];
var PROG_HEAD_ = ['ID', 'Topic', 'Outcome (short)', 'Status', 'Step', 'Learned on', 'Reviews correct', 'Next review', 'Misses', 'Notes', 'Updated'];
var LOG_HEAD_ = ['Date', 'ID', 'Kind', 'Result', 'Lane', 'Note', 'Event ID', 'Picked'];
var QUIZ_HEAD_ = ['Module ID', 'Topic', 'Module (name in the Practice tool)', 'Bank questions', 'Status', 'Last score %', 'Correct', 'Attempted on', 'Notes', 'Updated'];
var CHEAT_HEAD_ = ['ID', 'Group', 'Item', 'What to remember', 'Source'];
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
  var data = pull_(body);
  data.merged = res;
  return data;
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
      default: return out_({ ok: false, error: 'Unknown action' });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}
