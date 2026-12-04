// Runs apps-script/Code.gs unchanged against in-memory stand-ins for Google's services.
const fs = require('fs'), vm = require('vm'), path = require('path');
function makeEnv(opts) {
  opts = opts || {};
  const state = { sheets: {}, props: {}, pushes: [], now: opts.now || new Date('2026-11-23T00:00:00Z'), tz: 'Etc/GMT-8', triggers: [], names: {}, calls: { reads: 0, writes: 0 }, flushes: 0, sheetTz: opts.sheetTz || '', pushCodes: opts.pushCodes || null, pushBody: opts.pushBody || '' };
  const nodeCrypto = require('crypto');
  // Apps Script byte arrays are signed (-128..127); these two convert to and from Node buffers.
  // Strict: a string, or a plain Array of integers in -128..127 (no typed arrays, no 0..255 values), as the real services require.
  const isSigned = x => Array.isArray(x) && x.every(b => Number.isInteger(b) && b >= -128 && b <= 127);
  const toBuf = x => {
    if (typeof x === 'string') return Buffer.from(x, 'utf8');
    if (!isSigned(x)) throw new Error('Not a byte array (plain Array of integers -128..127 expected)');
    return Buffer.from(x.map(b => b & 255));
  };
  const toSigned = buf => Array.from(buf).map(b => (b > 127 ? b - 256 : b));
  function sheet(name) {
    const sh = state.sheets[name] || (state.sheets[name] = { name, rows: [], max: 50, frozen: 0 });
    function grow(r, c) { while (sh.rows.length < r) sh.rows.push([]); for (let i = 0; i < r; i++) while (sh.rows[i].length < c) sh.rows[i].push(''); }
    return {
      getLastRow() { let n = sh.rows.length; while (n > 0 && sh.rows[n - 1].every(v => v === '' || v == null)) n--; return n; },
      getMaxRows() { return Math.max(sh.max, sh.rows.length); },
      getMaxColumns() { return Math.max(sh.maxc || 26, ...sh.rows.map(r => r.length)); },
      insertColumnsAfter(_, n) { sh.maxc = this.getMaxColumns() + n; },
      insertRowsAfter(_, n) { sh.max = this.getMaxRows() + n; },
      setFrozenRows(n) { sh.frozen = n; },
      deleteRow(r) { sh.rows.splice(r - 1, 1); },
      getRange(r, c, nr, nc) {
        nr = nr || 1; nc = nc || 1;
        const read = () => { grow(r + nr - 1, c + nc - 1); return sh.rows.slice(r - 1, r - 1 + nr).map(row => row.slice(c - 1, c - 1 + nc)); };
        const write = v => { grow(r + nr - 1, c + nc - 1); v.forEach((row, i) => row.forEach((x, j) => { sh.rows[r - 1 + i][c - 1 + j] = x; })); return api; };
        const api = {
          getValues() { state.calls.reads++; return read(); },
          getValue() { state.calls.reads++; return read()[0][0]; },
          // what the sheet shows: text as typed, numbers as text, dates as YYYY-MM-DD in the test zone
          getDisplayValues() {
            state.calls.reads++;
            return read().map(row => row.map(x => {
              if (x == null) return '';
              if (x instanceof Date) { const m = new Date(x.getTime() + 8 * 3600 * 1000); return m.getUTCFullYear() + '-' + String(m.getUTCMonth() + 1).padStart(2, '0') + '-' + String(m.getUTCDate()).padStart(2, '0'); }
              return String(x);
            }));
          },
          setValues(v) { state.calls.writes++; return write(v); },
          setValue(x) { state.calls.writes++; return write([[x]]); },
          clearContent() { grow(Math.min(r + nr - 1, sh.rows.length), 1); for (let i = r - 1; i < Math.min(r - 1 + nr, sh.rows.length); i++) for (let j = c - 1; j < c - 1 + nc; j++) if (sh.rows[i][j] !== undefined) sh.rows[i][j] = ''; return api; },
          setFontWeight() { return api; }, setNumberFormat() { return api; }, setNumberFormats() { return api; },
        };
        return api;
      },
    };
  }
  const ss = {
    getSheetByName(n) { return state.sheets[n] ? sheet(n) : null; },
    insertSheet(n) { return sheet(n); },
    getSpreadsheetTimeZone() { return state.sheetTz || state.tz; },
    getRangeByName(n) { const t = state.names[n]; return t ? sheet(t.sheet).getRange(t.row, t.col) : null; },
    getId() { return 'SHEET1'; },
  };
  const RealDate = Date;
  class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(state.now.getTime()); } static now() { return state.now.getTime(); } }
  const pad = n => String(n).padStart(2, '0');
  const ctx = {
    Date: FakeDate, JSON, Math, Number, String, Object, Array, RegExp, encodeURIComponent, Error,
    Logger: { log() {} },
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, flush() { state.flushes++; }, getUi() { throw new Error('no ui'); } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in state.props ? state.props[k] : null), setProperty: (k, v) => { state.props[k] = String(v); }, deleteProperty: k => { delete state.props[k]; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { if (state.lockBusy) throw new Error('Could not obtain lock'); }, releaseLock() {} }) },
    Session: { getScriptTimeZone: () => state.tz },
    Utilities: {
      getUuid: () => nodeCrypto.randomUUID(),
      parseDate(text, tz, pattern) { const [y, m, d] = text.split('-').map(Number); return new RealDate(Date.UTC(y, m - 1, d) - 8 * 3600 * 1000); },
      DigestAlgorithm: { MD5: 'md5', SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      computeDigest(alg, value) { return toSigned(nodeCrypto.createHash(alg).update(toBuf(value)).digest()); },
      computeHmacSha256Signature(value, key) { return toSigned(nodeCrypto.createHmac('sha256', toBuf(key)).update(toBuf(value)).digest()); },
      base64EncodeWebSafe(bytes) { return toBuf(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'); },
      base64DecodeWebSafe(str) {
        if (String(str).length % 4 !== 0) throw new Error('Invalid input: unpadded base64');
        return toSigned(Buffer.from(String(str), 'base64'));
      },
      newBlob(str) { return { getBytes: () => toSigned(Buffer.from(String(str), 'utf8')) }; },
      formatDate(d, tz, pattern) {
        const m = new RealDate(d.getTime() + 8 * 3600 * 1000); // the test zone is UTC+8 all year
        const parts = { yyyy: m.getUTCFullYear(), MM: pad(m.getUTCMonth() + 1), dd: pad(m.getUTCDate()), HH: pad(m.getUTCHours()), mm: pad(m.getUTCMinutes()), ss: pad(m.getUTCSeconds()) };
        return pattern.replace(/yyyy|MM|dd|HH|mm|ss/g, t => parts[t]);
      },
    },
    UrlFetchApp: {
      fetch(url, o) {
        if (opts.pushThrows) throw new Error('DNS error: ' + url);
        // state.pushCodes: an array of codes used in order (then 201), or a function of the url; the value 'throw' makes the call fail.
        if (o && o.payload !== undefined && !isSigned(o.payload)) throw new Error('Invalid payload: a plain Array of integers -128..127 is expected');
        let code = opts.pushFails ? 500 : 201;
        if (state.pushCodes) {
          code = typeof state.pushCodes === 'function' ? state.pushCodes(url) : (state.pushCodes.length ? state.pushCodes.shift() : 201);
          if (code === 'throw') throw new Error('DNS error: ' + url);
        }
        state.pushes.push({ url, text: o.payload, headers: o.headers, bytes: Array.isArray(o.payload) ? Buffer.from(o.payload.map(b => b & 255)) : undefined, options: o, code });
        return { getResponseCode: () => code, getContentText: () => state.pushBody || '' };
      },
    },
    ScriptApp: { getProjectTriggers: () => state.triggers.slice(), deleteTrigger(t) { state.triggers = state.triggers.filter(x => x !== t); }, newTrigger: fn => ({ timeBased: () => ({ everyHours: () => ({ create() { state.triggers.push({ getHandlerFunction: () => fn }); } }) }) }) },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    HtmlService: {},
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8'), ctx);
  const api = {
    state, ctx,
    nameRange(name, sheetName, row, col) { state.names[name] = { sheet: sheetName, row, col }; },
    set(name, row, col, v) { sheet(name).getRange(row, col).setValues([[v]]); },
    resetCalls() { state.calls.reads = 0; state.calls.writes = 0; },
    setNow(iso) { state.now = new RealDate(iso); },
    seed(name, rows) { const sh = sheet(name); rows.forEach((r, i) => sh.getRange(i + 1, 1, 1, r.length).setValues([r])); },
    append(name, row) { const sh = sheet(name); sh.getRange(sh.getLastRow() + 1, 1, 1, row.length).setValues([row]); },
    rows(name) { return (state.sheets[name] || { rows: [] }).rows.filter(r => r.some(v => v !== '' && v != null)); },
    post(body) { return JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(Object.assign({ key: state.props.KEY }, body)) } }).text); },
  };
  return api;
}
module.exports = { makeEnv };
