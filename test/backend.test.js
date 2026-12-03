// Runs apps-script/Code.gs against the in-memory stand-ins in mock.js. Sample data is invented.
const assert = require('assert');
const crypto = require('crypto');
const { makeEnv } = require('./mock');
let passed = 0, failed = 0;
// Tests are queued and run one after the other, so a test may be async (WebCrypto is).
const queue = [];
function test(name, fn) { queue.push([name, fn]); }
async function runAll() {
  for (const [name, fn] of queue) {
    try { await fn(); passed++; console.log('ok  ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n' + (e && e.stack ? e.stack : e)); }
  }
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}
const STATE = [['Setting', 'Value', 'Note'], ['Lane A current outcome', '4.1.1'], ['Lane A step', '1'], ['Lane B current outcome', '2.1.1'], ['Lane B step', '1'],
  ['Active lane', 'A'], ['Lessons in a row', '0'], ['Last session date', ''], ['Total outcomes', 365]];
function q(id, seq, use, ans) { return [id, String(seq), use, use + ' ' + id + ' ' + seq, 'opt a', 'opt b', 'opt c', ans || '', 'why', 's01', 'wa', 'wb', 'wc']; }
function fresh(extra) {
  const env = makeEnv(Object.assign({ now: new Date('2026-11-25T02:00:00Z') }, extra)); // 10:00 in the test zone (UTC+8)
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


/* ---------- notifications ---------- */

const subtle = crypto.webcrypto.subtle;
const b64u = buf => Buffer.from(buf).toString('base64url');
const u8 = buf => new Uint8Array(buf);
const ORIGIN = 'https://app.example.org';
// A receiver: what a browser keeps for one saved device. Generated fresh every time.
function receiver(host) {
  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  return { ecdh, auth: crypto.randomBytes(16), endpoint: 'https://' + (host || 'fcm.googleapis.com') + '/send/' + crypto.randomBytes(12).toString('hex') };
}
function subOf(r) { return { endpoint: r.endpoint, keys: { p256dh: b64u(r.ecdh.getPublicKey()), auth: b64u(r.auth) } }; }
function addDevice(env, r, label) { return env.post({ action: 'subscribe', sub: subOf(r), label: label || 'Device A', origin: ORIGIN }); }
function pointToKey(pub65) {
  return crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(pub65.subarray(1, 33)), y: b64u(pub65.subarray(33, 65)) }, format: 'jwk' });
}
// RFC 8291 decryption done by WebCrypto, the way a browser would do it.
async function decryptFor(r, body) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20], asPub = body.subarray(21, 21 + idlen), ct = body.subarray(21 + idlen);
  assert.strictEqual(rs, 4096); assert.strictEqual(idlen, 65);
  const priv = r.ecdh.getPrivateKey(), pub = r.ecdh.getPublicKey();
  const mine = await subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: b64u(Buffer.concat([Buffer.alloc(32 - priv.length), priv])), x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const theirs = await subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: theirs }, mine, 256);
  const hk = async (key, salt2, info, bits) => subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: salt2, info }, await subtle.importKey('raw', key, 'HKDF', false, ['deriveBits']), bits);
  const ikm = await hk(secret, r.auth, Buffer.concat([Buffer.from('WebPush: info\0'), pub, asPub]), 256);
  const cek = await hk(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hk(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 96);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const plain = Buffer.from(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ct));
  assert.strictEqual(plain[plain.length - 1], 2, 'single last record delimiter');
  return plain.subarray(0, plain.length - 1);
}
const lastPush = env => env.state.pushes[env.state.pushes.length - 1];
const TEST_PAYLOAD = { title: 'CFA Review', body: 'Test notification', url: './' };

test('setup creates the Notification Devices tab with its headers', () => {
  const env = fresh();
  assert.deepStrictEqual(env.rows('Notification Devices')[0], ['Label', 'Endpoint', 'P256DH', 'Auth', 'Added', 'Last status', 'Last sent']);
  env.ctx.setup(); // safe to run again
  assert.strictEqual(env.rows('Notification Devices').length, 1);
});

test('a: the JWT signature verifies against the public key from pushkey', () => {
  const env = fresh();
  const pk = env.post({ action: 'pushkey' }).data.publicKey;
  assert.strictEqual(pk, env.state.props.PUSH_PUB);
  const key = pointToKey(Buffer.from(pk, 'base64url'));
  for (let i = 0; i < 12; i++) {
    const r = receiver(); addDevice(env, r, 'Device ' + i);
    env.post({ action: 'pushtest' });
    const h = lastPush(env).headers.Authorization;
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h);
    assert.ok(m, h);
    assert.strictEqual(m[4], pk);
    const sig = Buffer.from(m[3], 'base64url');
    assert.strictEqual(sig.length, 64);
    assert.ok(crypto.verify('sha256', Buffer.from(m[1] + '.' + m[2]), { key, dsaEncoding: 'ieee-p1363' }, sig), 'signature ' + i);
  }
});

test('b: payloads decrypt with WebCrypto for 25 fresh key pairs, and with multi-byte text', async () => {
  const env = fresh();
  for (let i = 0; i < 25; i++) {
    const r = receiver(); addDevice(env, r);
    env.state.pushes.length = 0;
    env.post({ action: 'pushtest' });
    const pushes = env.state.pushes;
    assert.strictEqual(pushes.length, 1);
    assert.deepStrictEqual(JSON.parse((await decryptFor(r, pushes[0].bytes)).toString('utf8')), TEST_PAYLOAD);
    env.post({ action: 'unsubscribe', endpoint: r.endpoint });
  }
  // multi-byte text, lengths around the AES block size, and a large payload
  const r = receiver(); addDevice(env, r);
  const dev = { endpoint: r.endpoint, p256dh: b64u(r.ecdh.getPublicKey()), auth: b64u(r.auth) };
  const texts = ['Réviser : écoute 日本語 テスト ✓ 🎓', '', 'x', 'y'.repeat(15), 'y'.repeat(16), 'y'.repeat(17), 'z'.repeat(1000), 'é'.repeat(1400)];
  for (const t of texts) {
    env.ctx.sendPush_(dev, { body: t });
    assert.deepStrictEqual(JSON.parse((await decryptFor(r, lastPush(env).bytes)).toString('utf8')), { body: t });
  }
  assert.throws(() => env.ctx.sendPush_(dev, { body: 'q'.repeat(3000) }), /too large/);
  assert.ok(env.ctx.sendPush_(dev, { body: 'q'.repeat(2980) }).status);
});

test('c: JWT claims, header fields and request headers', () => {
  const env = fresh();
  const r = receiver('updates.push.services.mozilla.com'); addDevice(env, r);
  env.post({ action: 'pushtest' });
  const p = lastPush(env);
  assert.strictEqual(p.url, r.endpoint);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(p.headers.Authorization);
  assert.ok(m);
  assert.deepStrictEqual(JSON.parse(Buffer.from(m[1], 'base64url')), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(m[2], 'base64url'));
  const now = Math.floor(env.state.now.getTime() / 1000);
  assert.strictEqual(claims.aud, 'https://updates.push.services.mozilla.com');
  assert.ok(claims.exp > now && claims.exp <= now + 24 * 3600, 'exp within 24 hours');
  assert.strictEqual(claims.sub, ORIGIN);
  assert.deepStrictEqual(Object.keys(claims).sort(), ['aud', 'exp', 'sub']);
  assert.strictEqual(Buffer.from(m[4], 'base64url').length, 65);
  assert.strictEqual(p.headers.TTL, '86400'); assert.strictEqual(p.headers.Urgency, 'high'); assert.strictEqual(p.headers['Content-Encoding'], 'aes128gcm');
  assert.strictEqual(p.options.contentType, 'application/octet-stream'); assert.strictEqual(p.options.muteHttpExceptions, true); assert.strictEqual(p.options.method, 'post');
  assert.ok(Array.isArray(p.options.payload) && p.options.payload.every(b => b >= -128 && b <= 127), 'payload is a signed byte array');
});

test('d: HKDF, AES-128-GCM, ECDH and key derivation match Node', () => {
  const env = fresh(), c = env.ctx;
  for (const len of [12, 16, 32, 33, 64, 100]) {
    const salt = crypto.randomBytes(16), ikm = crypto.randomBytes(32), info = crypto.randomBytes(20);
    assert.deepStrictEqual(Buffer.from(c.hkdf_(u8(salt), u8(ikm), u8(info), len)), Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len)));
  }
  for (const len of [0, 1, 15, 16, 17, 31, 32, 33, 100, 1000]) for (let i = 0; i < 4; i++) {
    const key = crypto.randomBytes(16), nonce = crypto.randomBytes(12), plain = crypto.randomBytes(len);
    const cp = crypto.createCipheriv('aes-128-gcm', key, nonce), expect = Buffer.concat([cp.update(plain), cp.final(), cp.getAuthTag()]);
    assert.deepStrictEqual(Buffer.from(c.gcm_(u8(key), u8(nonce), u8(plain))), expect, 'gcm length ' + len);
  }
  for (let i = 0; i < 30; i++) {
    const a = crypto.createECDH('prime256v1'), b = crypto.createECDH('prime256v1');
    a.generateKeys(); b.generateKeys();
    const d = BigInt('0x' + a.getPrivateKey('hex'));
    assert.deepStrictEqual(Buffer.from(c.pubFromPriv_(d)), a.getPublicKey(), 'public key');
    assert.deepStrictEqual(Buffer.from(c.ecdh_(d, u8(b.getPublicKey()))), a.computeSecret(b.getPublicKey()), 'shared secret');
  }
  // small scalars and the group order edge
  const g = crypto.createECDH('prime256v1');
  for (const d of [1n, 2n, 3n, 255n, 256n]) { g.setPrivateKey(Buffer.from(d.toString(16).padStart(64, '0'), 'hex')); assert.deepStrictEqual(Buffer.from(c.pubFromPriv_(d)), g.getPublicKey()); }
  const n = c.P256_N_; // the script's own group order, checked against Node just below
  g.setPrivateKey(Buffer.from((n - 1n).toString(16), 'hex')); assert.deepStrictEqual(Buffer.from(c.pubFromPriv_(n - 1n)), g.getPublicKey());
  // ECDSA: verifies in Node, and the same key and message always give the same signature (RFC 6979)
  for (let i = 0; i < 25; i++) {
    const k = crypto.createECDH('prime256v1'); k.generateKeys();
    const d = BigInt('0x' + k.getPrivateKey('hex')), msg = crypto.randomBytes(1 + i * 7);
    const sig = c.ecdsaSign_(d, u8(msg));
    assert.strictEqual(sig.length, 64);
    assert.ok(crypto.verify('sha256', msg, { key: pointToKey(k.getPublicKey()), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig)));
    assert.deepStrictEqual(Buffer.from(c.ecdsaSign_(d, u8(msg))), Buffer.from(sig));
  }
  // the S-box was generated, not typed in: spot checks of well-known entries
  assert.deepStrictEqual([0, 1, 2, 83, 255].map(i => c.AES_SBOX_[i]), [0x63, 0x7c, 0x77, 0xed, 0x16]);
});

test('d2: points that are not on the curve are rejected, valid ones decoded', () => {
  const env = fresh(), c = env.ctx, k = crypto.createECDH('prime256v1'); k.generateKeys();
  const good = k.getPublicKey();
  assert.ok(c.decodePoint_(u8(good)));
  const badY = Buffer.from(good); badY[64] ^= 1;
  assert.strictEqual(c.decodePoint_(u8(badY)), null);
  assert.strictEqual(c.decodePoint_(u8(good.subarray(0, 64))), null);
  assert.strictEqual(c.decodePoint_(u8(Buffer.concat([good, Buffer.from([0])]))), null);
  const compressed = Buffer.from(good); compressed[0] = 2; assert.strictEqual(c.decodePoint_(u8(compressed)), null);
  assert.strictEqual(c.decodePoint_(u8(Buffer.alloc(65))), null);
  const big = Buffer.from(good); big.fill(0xff, 1, 33); assert.strictEqual(c.decodePoint_(u8(big)), null);
  assert.throws(() => c.ecdh_(5n, u8(badY)), /Invalid push keys/);
});

test('d3: random bytes are the right length, differ between calls and never use Math.random', () => {
  const env = fresh(), c = env.ctx;
  const seen = new Set();
  for (const n of [1, 16, 32, 33, 64, 100]) assert.strictEqual(c.rand_(n).length, n);
  for (let i = 0; i < 50; i++) seen.add(Buffer.from(c.rand_(32)).toString('hex'));
  assert.strictEqual(seen.size, 50);
  assert.ok(env.state.props.PUSH_SALT && env.state.props.PUSH_SALT.length >= 64);
  assert.ok(!/Math\.random/.test(require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8')));
});

test('e: the allow-list takes the four host families and refuses the rest', () => {
  const env = fresh(), h = env.ctx.pushHost_;
  assert.strictEqual(h('https://web.push.apple.com/abc123'), 'web.push.apple.com');
  assert.strictEqual(h('https://fcm.googleapis.com/fcm/send/abc:def'), 'fcm.googleapis.com');
  assert.strictEqual(h('https://updates.push.services.mozilla.com/wpush/v2/abc'), 'updates.push.services.mozilla.com');
  assert.strictEqual(h('https://db5p.notify.windows.com/?token=abc'), 'db5p.notify.windows.com');
  assert.strictEqual(h('https://a.b.notify.windows.com/w/?token=x'), 'a.b.notify.windows.com');
  assert.strictEqual(h('https://api.push.apple.com/3/device/abc'), 'api.push.apple.com');
  assert.strictEqual(h('https://a-1.b.push.apple.com/x'), 'a-1.b.push.apple.com');
  assert.strictEqual(h('https://fcm.googleapis.com/fcm/send/a%20b:c-d_e~f?x=1&y=[2]'), 'fcm.googleapis.com');
  for (const bad of [
    'http://fcm.googleapis.com/x', 'https://example.org/x', 'https://fcm.googleapis.com.example.org/x', 'https://examplefcm.googleapis.com/x',
    'https://web.push.apple.com.evil.test/x', 'https://notify.windows.com/x', 'https://x.notify.windows.com.example.org/x', 'https://xnotify.windows.com/x',
    'https://.notify.windows.com/x', 'https://a..notify.windows.com/x', 'https://fcm.googleapis.com:443/x', 'https://fcm.googleapis.com:8443/x',
    'https://user@fcm.googleapis.com/x', 'https://user:pw@fcm.googleapis.com/x', 'https://evil.test@fcm.googleapis.com/x', 'https://fcm.googleapis.com@evil.test/x',
    'https://fcm.googleapis.com\\@evil.test/x', 'https://fcm.googleapis.com#@evil.test', 'https://FCM.googleapis.com/x', 'https://fcm.googleapis.com /x',
    'https://push.apple.com.example.org/x', 'https://xpush.apple.com/x', 'https://push.apple.com/x', 'https://A.push.apple.com/x', 'https://a.push.apple.com.evil.test/x',
    'https://fcm.googleapis.com/a b', 'https://fcm.googleapis.com/a\tb', 'https://fcm.googleapis.com/a\x7fb', 'https://fcm.googleapis.com/a#b', 'https://fcm.googleapis.com/a\\b',
    'https://fcm.googleapis.com/caf\u00e9', 'https://fcm.googleapis.com/?q=\u00e9', 'https://fcm.googleapis.com/a\nb',
    'ftp://fcm.googleapis.com/x', '//fcm.googleapis.com/x', 'fcm.googleapis.com/x', '', ' https://fcm.googleapis.com/x', 'https://', null, undefined, 5, {}]) assert.strictEqual(h(bad), '', String(bad));
});

test('f: subscribe saves, updates in place, unsubscribe removes, bad keys are refused', () => {
  const env = fresh();
  const r = receiver();
  let res = addDevice(env, r, '  Device A  ');
  assert.deepStrictEqual(res, { ok: true, data: { label: 'Device A', host: 'fcm.googleapis.com' } });
  assert.strictEqual(env.rows('Notification Devices').length, 2);
  assert.strictEqual(env.state.props.PUSH_SUB, ORIGIN);
  res = env.post({ action: 'subscribe', sub: subOf(r), label: 'Device B' });
  assert.strictEqual(res.data.label, 'Device B');
  const rows = env.rows('Notification Devices');
  assert.strictEqual(rows.length, 2); assert.strictEqual(rows[1][0], 'Device B'); assert.strictEqual(rows[1][1], r.endpoint);
  const r2 = receiver('web.push.apple.com'); addDevice(env, r2, 'Device C');
  assert.strictEqual(env.rows('Notification Devices').length, 3);
  assert.deepStrictEqual(env.post({ action: 'unsubscribe', endpoint: r.endpoint }), { ok: true, data: { removed: true } });
  assert.deepStrictEqual(env.post({ action: 'unsubscribe', endpoint: r.endpoint }), { ok: true, data: { removed: false } });
  assert.strictEqual(env.rows('Notification Devices').length, 2);
  assert.strictEqual(env.rows('Notification Devices')[1][0], 'Device C');
  // label rules: capped at 40, falls back to the sync device name, then 'Device'; formula-looking text is neutralised
  assert.strictEqual(env.post({ action: 'subscribe', sub: subOf(r), label: 'L'.repeat(60), origin: ORIGIN }).data.label.length, 40);
  assert.strictEqual(env.post({ action: 'subscribe', sub: subOf(r), label: '  ', device: 'Phone 1' }).data.label, 'Phone 1');
  assert.strictEqual(env.post({ action: 'subscribe', sub: subOf(r) }).data.label, 'Device');
  env.post({ action: 'subscribe', sub: subOf(r), label: '=1+1' });
  assert.strictEqual(env.state.sheets['Notification Devices'].rows[env.rows('Notification Devices').length - 1][0], ' =1+1');
  // origin: a non-https origin is not stored and does not overwrite the saved one
  env.post({ action: 'subscribe', sub: subOf(r), origin: 'http://localhost:8080' });
  env.post({ action: 'subscribe', sub: subOf(r), origin: 'http://127.0.0.1:5000' });
  env.post({ action: 'subscribe', sub: subOf(r), origin: 'https://evil.example.org/path' });
  assert.strictEqual(env.state.props.PUSH_SUB, ORIGIN);
  env.post({ action: 'subscribe', sub: subOf(r), origin: 'https://other.example.net' });
  assert.strictEqual(env.state.props.PUSH_SUB, 'https://other.example.net');
  // refusals
  const before = env.rows('Notification Devices').length, refused = (sub, text) => { const x = env.post({ action: 'subscribe', sub }); assert.deepStrictEqual(x, { ok: false, error: text }); };
  const good = subOf(receiver());
  refused(Object.assign({}, good, { endpoint: 'https://example.org/push/1' }), 'Not a known push service');
  refused(Object.assign({}, good, { endpoint: 'http://fcm.googleapis.com/push/1' }), 'Not a known push service');
  refused(undefined, 'Not a known push service');
  const pub = Buffer.from(good.keys.p256dh, 'base64url');
  const off = Buffer.from(pub); off[64] ^= 1;
  refused({ endpoint: good.endpoint, keys: { p256dh: b64u(off), auth: good.keys.auth } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: b64u(pub.subarray(0, 64)), auth: good.keys.auth } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: b64u(Buffer.alloc(65)), auth: good.keys.auth } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: 'not base64 !', auth: good.keys.auth } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh, auth: b64u(crypto.randomBytes(15)) } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh, auth: b64u(crypto.randomBytes(17)) } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint, keys: { p256dh: good.keys.p256dh } }, 'Invalid push keys');
  refused({ endpoint: good.endpoint }, 'Invalid push keys');
  assert.strictEqual(env.rows('Notification Devices').length, before);
});

test('g: pushtest reports a status per device; 404 and 410 drop the device, other codes and a failed fetch keep it', () => {
  const env = fresh({ pushCodes: [410, 404, 201, 403, 500] });
  const rs = [receiver(), receiver('web.push.apple.com'), receiver('x1.notify.windows.com'), receiver(), receiver('updates.push.services.mozilla.com')];
  rs.forEach((r, i) => addDevice(env, r, 'Device ' + 'ABCDE'[i]));
  const res = env.post({ action: 'pushtest' });
  assert.deepStrictEqual(res.data.results, [
    { label: 'Device A', host: 'fcm.googleapis.com', status: 410, detail: '' }, { label: 'Device B', host: 'web.push.apple.com', status: 404, detail: '' },
    { label: 'Device C', host: 'x1.notify.windows.com', status: 201, detail: '' }, { label: 'Device D', host: 'fcm.googleapis.com', status: 403, detail: '' },
    { label: 'Device E', host: 'updates.push.services.mozilla.com', status: 500, detail: '' }]);
  const left = env.rows('Notification Devices').slice(1);
  assert.deepStrictEqual(left.map(r => r[0]), ['Device C', 'Device D', 'Device E']);
  assert.deepStrictEqual(left.map(r => r[5]), [201, 403, 500]);
  assert.ok(left.every(r => /^2026-11-25 10:00:00$/.test(r[6])));
  // a fetch exception: status 0, device kept
  env.state.pushCodes = ['throw', 201, 201];
  const r2 = env.post({ action: 'pushtest' }).data.results;
  assert.deepStrictEqual(r2.map(x => x.status), [0, 201, 201]);
  assert.strictEqual(env.rows('Notification Devices').length, 4);
  assert.strictEqual(env.rows('Notification Devices')[1][5], 0);
  const env2 = fresh({ pushThrows: true }); addDevice(env2, receiver());
  assert.deepStrictEqual(env2.post({ action: 'pushtest' }).data.results.map(x => x.status), [0]);
  assert.strictEqual(env2.rows('Notification Devices').length, 2);
  // sendPush_ itself
  const r = receiver(); const dev = { endpoint: r.endpoint, p256dh: b64u(r.ecdh.getPublicKey()), auth: b64u(r.auth) };
  env.state.pushCodes = [410];
  assert.deepStrictEqual(JSON.parse(JSON.stringify(env.ctx.sendPush_(dev, { a: 1 }))), { status: 410, host: 'fcm.googleapis.com', removed: true, detail: '' });
  env.state.pushCodes = (url) => 201;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(env.ctx.sendPush_(dev, { a: 1 }))), { status: 201, host: 'fcm.googleapis.com', removed: false, detail: '' });
  // nothing to send to is fine; no site address yet is an error
  const env3 = fresh();
  assert.deepStrictEqual(env3.post({ action: 'pushtest' }), { ok: false, error: 'Turn on notifications on a device first' });
  env3.post({ action: 'subscribe', sub: subOf(receiver()), origin: 'http://localhost:3000' });
  assert.deepStrictEqual(env3.post({ action: 'pushtest' }), { ok: false, error: 'Turn on notifications on a device first' });
  env3.post({ action: 'subscribe', sub: subOf(receiver()), origin: ORIGIN });
  assert.strictEqual(env3.post({ action: 'pushtest' }).data.results.length, 2);
});

test('j: a refusal body is kept as a short cleaned detail', () => {
  const env = fresh({ pushCodes: [403], pushBody: '{"reason":"BadJwtToken"}' });
  const r = receiver(); addDevice(env, r);
  const res = env.post({ action: 'pushtest' }).data.results;
  assert.strictEqual(res[0].status, 403);
  assert.ok(res[0].detail.includes('BadJwtToken'), res[0].detail);
  // a fetch that throws with a web address in its message
  const env2 = fresh({ pushThrows: true }); addDevice(env2, receiver());
  const d2 = env2.post({ action: 'pushtest' }).data.results[0];
  assert.strictEqual(d2.status, 0);
  assert.ok(d2.detail.includes('[address]') && !d2.detail.includes('https://'), d2.detail);
  // a stored device with bad keys is reported as not sent (-1) with a reason, and kept
  const env3 = fresh(); addDevice(env3, receiver());
  env3.append('Notification Devices', ['Device B', receiver().endpoint, 'bad', 'bad', '', '', '']);
  const res3 = env3.post({ action: 'pushtest' }).data.results;
  assert.strictEqual(res3.length, 2);
  assert.strictEqual(res3[1].status, -1); assert.ok(res3[1].detail.length > 0); assert.strictEqual(res3[1].host, 'fcm.googleapis.com');
  assert.strictEqual(env3.rows('Notification Devices')[2][5], -1);
  // details never carry the endpoint path, the private key, or long tokens, even when the push service echoes them
  const env4 = fresh(); const r4 = receiver(); r4.endpoint += crypto.randomBytes(24).toString('hex'); addDevice(env4, r4);
  env4.post({ action: 'pushkey' });
  const path = r4.endpoint.replace('https://fcm.googleapis.com', '');
  for (const body of ['bad request for ' + r4.endpoint, 'token ' + env4.state.props.PUSH_PRIV + ' rejected', 'path ' + path + ' unknown', 'x'.repeat(500), 'a\n\n  b\t c']) {
    env4.state.pushBody = body; env4.state.pushCodes = [400];
    const x = env4.post({ action: 'pushtest' }).data.results[0];
    assert.ok(!x.detail.includes(path) && !x.detail.includes(env4.state.props.PUSH_PRIV) && !x.detail.includes('https://'), x.detail);
    assert.ok(x.detail.length <= 120);
    if (body.startsWith('a')) assert.strictEqual(x.detail, 'a b c');
  }
  // 2xx answers have no detail even if the service sends a body
  env4.state.pushBody = 'created'; env4.state.pushCodes = [201];
  assert.strictEqual(env4.post({ action: 'pushtest' }).data.results[0].detail, '');
});

test('k: the test payload has no tag; at most 10 devices are sent to; at most 20 devices are kept', async () => {
  const env = fresh(), r = receiver(); addDevice(env, r);
  env.state.pushes.length = 0;
  env.post({ action: 'pushtest' });
  assert.deepStrictEqual(Object.keys(JSON.parse((await decryptFor(r, lastPush(env).bytes)).toString('utf8'))).sort(), ['body', 'title', 'url']);
  const env2 = fresh();
  for (let i = 0; i < 12; i++) addDevice(env2, receiver(), 'Device ' + i);
  env2.state.pushes.length = 0;
  assert.strictEqual(env2.post({ action: 'pushtest' }).data.results.length, 10);
  assert.strictEqual(env2.state.pushes.length, 10);
  for (let i = 12; i < 20; i++) assert.strictEqual(addDevice(env2, receiver(), 'Device ' + i).ok, true);
  assert.strictEqual(env2.rows('Notification Devices').length, 21);
  assert.deepStrictEqual(addDevice(env2, receiver(), 'One more'), { ok: false, error: 'Too many devices' });
  assert.strictEqual(env2.rows('Notification Devices').length, 21);
  // a device that is already saved can still be updated when the list is full
  const again = receiver(); env2.post({ action: 'unsubscribe', endpoint: env2.rows('Notification Devices')[1][1] });
  assert.strictEqual(addDevice(env2, again, 'Last').ok, true);
  assert.strictEqual(addDevice(env2, again, 'Renamed').data.label, 'Renamed');
  assert.strictEqual(env2.rows('Notification Devices').length, 21);
});

test('h: pushkey gives only the public key; keys are made once and reused; no response holds a secret', () => {
  const env = fresh();
  assert.strictEqual(env.state.props.PUSH_PRIV, undefined);
  const k1 = env.post({ action: 'pushkey' });
  assert.deepStrictEqual(Object.keys(k1), ['ok', 'data']); assert.deepStrictEqual(Object.keys(k1.data), ['publicKey']);
  const pub = Buffer.from(k1.data.publicKey, 'base64url');
  assert.strictEqual(pub.length, 65); assert.strictEqual(pub[0], 4); assert.ok(!/=/.test(k1.data.publicKey));
  const priv = env.state.props.PUSH_PRIV;
  assert.ok(priv && priv !== k1.data.publicKey);
  const node = crypto.createECDH('prime256v1'); node.setPrivateKey(Buffer.from(priv, 'base64url'));
  assert.deepStrictEqual(node.getPublicKey(), pub, 'the stored private key matches the public one');
  const all = [k1, env.post({ action: 'pushkey' })];
  const r = receiver(); all.push(addDevice(env, r)); all.push(env.post({ action: 'pushtest' })); all.push(env.post({ action: 'pull' })); all.push(env.post({ action: 'push' }));
  all.push(env.post({ action: 'unsubscribe', endpoint: r.endpoint })); all.push(env.post({ action: 'subscribe', sub: { endpoint: 'https://example.org/' } })); all.push(env.post({ action: 'nope' }));
  const text = JSON.stringify(all);
  assert.ok(!text.includes(priv) && !text.includes(env.state.props.PUSH_SALT));
  assert.deepStrictEqual(all[1], k1);
  assert.strictEqual(env.state.props.PUSH_PRIV, priv); assert.strictEqual(env.state.props.PUSH_PUB, k1.data.publicKey);
  // the private key and the salt never reach the sheet
  assert.ok(!JSON.stringify(env.state.sheets).includes(priv));
  // a second script instance with the same properties reuses the keys
  const saved = env.state.props, env2 = fresh(); env2.state.props = saved;
  assert.strictEqual(env2.post({ action: 'pushkey' }).data.publicKey, k1.data.publicKey);
});

test('i: a wrong key is refused for every new action', () => {
  const env = fresh();
  for (const action of ['pushkey', 'subscribe', 'unsubscribe', 'pushtest']) {
    const body = { key: 'nope', action, sub: subOf(receiver()), endpoint: 'https://fcm.googleapis.com/x', origin: ORIGIN };
    const r = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).text);
    assert.strictEqual(r.ok, false, action); assert.strictEqual(r.auth, true, action);
  }
  assert.strictEqual(env.rows('Notification Devices').length, 1);
  assert.strictEqual(env.state.props.PUSH_PRIV, undefined);
  assert.strictEqual(env.state.props.PUSH_SUB, undefined);
});

test('the version is 1.1.1', () => {
  assert.strictEqual(fresh().post({ action: 'ping' }).data.version, '1.1.1');
});
test('Code.gs holds only syntax the Apps Script editor parses (no BigInt literals, arrows, backticks, let/const/class)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  assert.deepStrictEqual(src.match(/\b(0x[0-9a-fA-F]+|[0-9]+)n\b/g), null);
  assert.ok(!src.includes('=>'));
  assert.ok(!src.includes('`'));
  assert.deepStrictEqual(src.match(/^\s*(let|const|class)\s/gm), null);
});

test('the P-256 constants match the curve Node reports', () => {
  const c = fresh().ctx, big = (b) => BigInt('0x' + b.toString('hex'));
  const pub = (d) => { const e = crypto.createECDH('prime256v1'); e.setPrivateKey(d); const k = e.getPublicKey(); return [big(k.subarray(1, 33)), big(k.subarray(33, 65))]; };
  const hex32 = (v) => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
  const P = BigInt(c.P256_P_), N = BigInt(c.P256_N_), B = BigInt(c.P256_B_), GX = BigInt(c.P256_GX_), GY = BigInt(c.P256_GY_);
  const g = pub(hex32(BigInt(1)));
  assert.strictEqual(g[0], GX); assert.strictEqual(g[1], GY);
  // n is the group order: n-1 gives the negated generator, n itself is refused
  const neg = pub(hex32(N - BigInt(1)));
  assert.strictEqual(neg[0], GX); assert.strictEqual(neg[1], P - GY);
  assert.throws(() => crypto.createECDH('prime256v1').setPrivateKey(hex32(N)));
  // p and b: y^2 = x^3 - 3x + b (mod p) for the generator and Node-made points
  const pts = [g, ...[0, 1].map(() => { const e = crypto.createECDH('prime256v1'); e.generateKeys(); const k = e.getPublicKey(); return [big(k.subarray(1, 33)), big(k.subarray(33, 65))]; })];
  pts.forEach(([x, y]) => assert.strictEqual(((y * y - x * x * x + BigInt(3) * x - B) % P + P) % P, BigInt(0)));
});

runAll();
