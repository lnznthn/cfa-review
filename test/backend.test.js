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

/* ---------- pace ledger (invented figures: weights 3/1/0, cure 2, dates in 2031) ---------- */

const plain = x => JSON.parse(JSON.stringify(x));
const PC = makeEnv().ctx;
const PS = () => ({ on: true, start: '2031-03-03', laterBy: '2031-03-30', earlierBy: '2031-03-23', decideBy: '2031-03-31', booked: false, w: [3, 1, 0], cure: 2, dow: 1, keepLongest: true, keepMonth: true });
const SESS = () => ({ '2031-03-03': 1, '2031-03-04': 4, '2031-03-05': 3, '2031-03-06': 4, '2031-03-07': 6, '2031-03-08': 2, '2031-03-10': 4 });
const TODAY = '2031-03-11';
function core(o) {
  o = Object.assign({ st: PS(), sessions: SESS(), quiz: ['2031-03-09'], packs: 40, today: TODAY, hist: { marks: [], through: '' }, answers: ['2031-03-11'] }, o || {});
  return plain(PC.paceCompute_(o.st, o.sessions, o.quiz, o.packs, o.today, o.hist, o.answers));
}
const cols = r => r.days.map(d => [d.date.slice(5), d.min, d.target, d.sessions, d.paid, d.opened, d.snapped, d.pile]);
const realMarks = r => r.newMarks.filter(m => m.kind !== 'quiz');
const sumDays = (line, from, to) => { let t = 0; for (let d = from; d <= to; d = PC.ymdAdd_(d, 1)) t += PC.paceDay_(line, d, [3, 1, 0]); return t; };

test('pace: date helpers and the line arithmetic', () => {
  assert.strictEqual(PC.ymdAdd_('2031-02-28', 1), '2031-03-01');
  assert.strictEqual(PC.ymdAdd_('2031-03-01', -1), '2031-02-28');
  assert.strictEqual(PC.ymdAdd_('2031-12-31', 1), '2032-01-01');
  assert.strictEqual(PC.ymdDow_('2031-03-03'), 1);
  assert.strictEqual(PC.ymdDow_('2031-03-09'), 0);
  assert.strictEqual(PC.ymdDow_('2031-03-08'), 6);
  assert.strictEqual(PC.ymdDiff_('2031-03-30', '2031-03-03'), 27);
  const l = plain(PC.paceLine_('2031-03-03', '2031-03-30', 64, [3, 1, 0]));
  assert.deepStrictEqual([l.Pi, l.T, l.rate], [64, 64, 1]);
  assert.strictEqual(PC.paceLine_('2031-03-03', '2031-03-23', 64, [3, 1, 0]).T, 48);
  assert.strictEqual(PC.paceLine_('2031-03-03', '2031-03-30', 64.3, [3, 1, 0]).Pi, 65);
  assert.strictEqual(PC.paceLine_('2031-03-03', '2031-03-30', 64.0000000001, [3, 1, 0]).Pi, 64);
  assert.strictEqual(PC.paceLine_('2031-03-03', '2031-03-30', 0, [3, 1, 0]).Pi, 0);
  assert.strictEqual(PC.paceLine_('2031-03-30', '2031-03-03', 5, [3, 1, 0]).T, 0);
  assert.strictEqual(PC.paceDay_(l, '2031-03-09', [3, 1, 0]), 0, 'a zero-weight day gets 0');
  assert.strictEqual(PC.paceDay_(l, '2031-03-31', [3, 1, 0]), 0, 'days after the finish get 0');
});

test('pace: base scenario, row by row', () => {
  const r = core();
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(cols(r), [
    ['03-03', 3, 4, 1, 0, 2, 0, 2], ['03-04', 3, 4, 4, 1, 0, 0, 1], ['03-05', 3, 4, 3, 0, 0, 1, 0], ['03-06', 4, 5, 4, 0, 0, 0, 0], ['03-07', 3, 4, 6, 0, 0, 0, 0],
    ['03-08', 1, 2, 2, 0, 0, 0, 0], ['03-09', 0, 0, 0, 0, 0, 0, 0], ['03-10', 3, 5, 4, 0, 0, 0, 0], ['03-11', 3, 4, 0, 0, 0, 0, 0]]);
  assert.strictEqual(r.days[0].marks, 'start');
  assert.strictEqual(r.days[3].marks, 'snap');
  assert.strictEqual(r.days[6].marks, 'quiz');
  assert.strictEqual(r.days[7].marks, 'weekly min, weekly target');
});

test('pace: the snap mark and the weekly marks', () => {
  const r = core(), marks = realMarks(r);
  assert.deepStrictEqual(marks.map(m => [m.date.slice(5), m.kind, m.line]), [['03-03', 'start', 'both'], ['03-06', 'snap', 'both'], ['03-10', 'weekly', 'min'], ['03-10', 'weekly', 'target']]);
  const start = marks[0], snap = marks[1], wmin = marks[2], wtgt = marks[3];
  assert.deepStrictEqual([start.p, start.pi, start.finish, start.dayBefore, start.rateBefore], [64, 64, '2031-03-30/2031-03-23', '', '']);
  assert.deepStrictEqual([snap.p, snap.T, snap.snapped, snap.dayBefore, snap.dayAfter], [56, 55, 1, 3, 4]);
  assert.deepStrictEqual([wmin.p, wmin.T, wmin.dayBefore, wmin.dayAfter, wmin.rateBefore, wmin.rateAfter, wmin.finish], [44, 48, 3, 3, 1.02, 0.92, '2031-03-30']);
  assert.deepStrictEqual([wtgt.p, wtgt.T, wtgt.finish], [44, 32, '2031-03-23']);
  // the week 03-10..03-16 adds up to 15 on the new minimum line against 16 on the old one
  assert.strictEqual(sumDays(PC.paceLine_('2031-03-10', '2031-03-30', 44, [3, 1, 0]), '2031-03-10', '2031-03-16'), 15);
  assert.strictEqual(sumDays(PC.paceLine_('2031-03-06', '2031-03-30', 56, [3, 1, 0]), '2031-03-10', '2031-03-16'), 16);
  assert.strictEqual(r.newMarks.length, 5);
  assert.deepStrictEqual(r.newMarks[4], { date: '2031-03-09', kind: 'quiz', line: '-', p: '', pi: '', finish: '', dayBefore: '', dayAfter: '', rateBefore: '', rateAfter: '', snapped: '', note: 'quiz day', T: '' });
});

test('pace: today block', () => {
  const n = core().now;
  assert.deepStrictEqual([n.status, n.today, n.owedToday, n.minToday, n.targetToday, n.pileTotal, n.pile], ['ok', TODAY, 3, 3, 4, 0, []]);
  assert.deepStrictEqual([n.streak, n.streakAtRisk, n.longestStreak, n.keptThisMonth, n.decidedThrough], [9, false, 9, 9, TODAY]);
  assert.deepStrictEqual([n.minRate, n.targetRate, n.targetOn, n.laterDaysLeft, n.earlierDaysLeft, n.behindLater, n.behindEarlier], [0.92, 1.38, true, 20, 13, 2, 5]);
  assert.deepStrictEqual(n.lastRebase, { date: '2031-03-10', kind: 'weekly', before: 3, after: 3 });
  assert.strictEqual(core().through, TODAY);
});

test('pace: a clear variant (three sessions on the due day become four) opens no snap', () => {
  const s = SESS(); s['2031-03-05'] = 4;
  const r = core({ sessions: s, packs: 39 });
  assert.deepStrictEqual([r.days[2].paid, r.days[2].pile, r.days[2].snapped], [1, 0, 0]);
  assert.strictEqual(r.days[3].min, 3);
  assert.ok(!realMarks(r).some(m => m.kind === 'snap'));
});

test('pace: every week and the whole line add up to the whole number of packs', () => {
  const l = PC.paceLine_('2031-03-03', '2031-03-30', 64, [3, 1, 0]), t = PC.paceLine_('2031-03-03', '2031-03-23', 64, [3, 1, 0]);
  assert.strictEqual(sumDays(l, '2031-03-03', '2031-03-09'), 16);
  assert.strictEqual(sumDays(t, '2031-03-03', '2031-03-09'), 22);
  assert.strictEqual(sumDays(l, '2031-03-03', '2031-03-30'), 64);
  assert.strictEqual(sumDays(t, '2031-03-03', '2031-03-23'), 64);
  for (const P of [1, 7, 13, 50, 64.2, 99]) for (const W of ['2031-03-12', '2031-03-23', '2031-04-02']) {
    const x = PC.paceLine_('2031-03-03', W, P, [3, 1, 0]);
    assert.strictEqual(sumDays(x, '2031-03-03', W), x.Pi, P + ' ' + W);
  }
});

test('pace: a late session cannot undo a saved snap; before any run it prevents the snap', () => {
  const first = core({ today: '2031-03-10', answers: [] });
  assert.ok(realMarks(first).some(m => m.kind === 'snap'));
  const base = core();
  const s = SESS(); s['2031-03-05'] = 4;
  const late = core({ sessions: s, packs: 39, hist: { marks: first.newMarks, through: first.through } });
  assert.deepStrictEqual([late.days[2].paid, late.days[2].snapped, late.days[2].pile], [1, 0, 0]);
  assert.deepStrictEqual(late.days.slice(3).map(d => [d.date, d.min, d.target]), base.days.slice(3).map(d => [d.date, d.min, d.target]));
  assert.strictEqual(late.newMarks.length, 0);
  assert.strictEqual(late.now.minToday, 3);
  // the same session arriving before any run on 03-06
  const early = core({ today: '2031-03-05', sessions: { '2031-03-03': 1, '2031-03-04': 4, '2031-03-05': 3 }, packs: 56, answers: [], quiz: [] });
  const s2 = SESS(); s2['2031-03-05'] = 4;
  const none = core({ sessions: s2, packs: 39, hist: { marks: early.newMarks, through: early.through } });
  assert.ok(!realMarks(none).some(m => m.kind === 'snap'));
  assert.ok(none.days.every(d => d.snapped === 0));
  assert.strictEqual(none.days[3].min, 3);
});

test('pace: a quiz day keeps the streak and reduces nothing; without it the streak breaks', () => {
  const r = core();
  assert.deepStrictEqual([r.days[6].kept, r.days[6].quiz, r.days[6].min, r.days[6].owed], [true, true, 0, 0]);
  const q2 = core({ quiz: [], answers: ['2031-03-11'] });
  assert.deepStrictEqual([q2.days[6].streak, q2.days[7].streak, q2.now.streak, q2.now.longestStreak, q2.now.keptThisMonth], [0, 1, 2, 6, 8]);
  assert.strictEqual(q2.newMarks.filter(m => m.kind === 'quiz').length, 0);
  // a quiz on a day with owed work does not lower it
  const q3 = core({ quiz: ['2031-03-11'], answers: [] });
  assert.strictEqual(q3.now.owedToday, 3);
  assert.strictEqual(q3.now.streakAtRisk, false);
  // not kept today: the streak stays and is at risk
  const q4 = core({ answers: [], quiz: ['2031-03-09'] });
  assert.deepStrictEqual([q4.now.streak, q4.now.streakAtRisk], [8, true]);
});

test('pace: the earlier window is dropped when it is not booked by its decide-by day', () => {
  const st = PS(); st.decideBy = '2031-03-07';
  const r = core({ st });
  const off = r.newMarks.filter(m => m.kind === 'target off');
  assert.deepStrictEqual(off.map(m => [m.date, m.line]), [['2031-03-08', 'target']]);
  assert.strictEqual(r.days[4].target, 4);
  assert.ok(r.days.slice(5).every(d => d.target === null));
  assert.deepStrictEqual([r.now.targetOn, r.now.targetToday, r.now.targetRate, r.now.earlierDaysLeft, r.now.behindEarlier], [false, null, null, null, null]);
  assert.ok(!realMarks(r).some(m => m.kind === 'weekly' && m.line === 'target'));
  const st2 = PS(); st2.decideBy = '2031-03-07'; st2.booked = true;
  const b = core({ st: st2 });
  assert.ok(!b.newMarks.some(m => m.kind === 'target off'));
  assert.strictEqual(b.now.targetOn, true);
  // once saved, the drop stands even if booked is set later
  const again = core({ st: st2, hist: { marks: r.newMarks, through: r.through } });
  assert.strictEqual(again.now.targetOn, false);
  assert.deepStrictEqual(again.days, r.days);
});

test('pace: packs left may be a decimal; the raw value is stored and the whole number is used', () => {
  const r = core({ packs: 40.3 });
  const start = r.newMarks[0];
  assert.deepStrictEqual([start.p, start.pi], [64.3, 65]);
  assert.strictEqual(sumDays(PC.paceLine_('2031-03-03', '2031-03-30', 64.3, [3, 1, 0]), '2031-03-03', '2031-03-30'), 65);
  assert.strictEqual(r.days[0].min, 4);
  assert.strictEqual(r.now.status, 'ok');
});

test('pace: nothing before the start date opens arrears; before it the status is not started', () => {
  const st = PS(); st.start = '2031-03-10';
  const r = core({ st });
  assert.strictEqual(r.days[0].date, '2031-03-10');
  assert.strictEqual(r.newMarks.filter(m => m.kind === 'start')[0].p, 44);
  assert.ok(r.days.every(d => d.opened === 0 && d.pile === 0));
  assert.strictEqual(r.now.streak, 9, 'the streak uses all history');
  const early = core({ today: '2031-03-02', sessions: {}, answers: [], quiz: ['2031-03-01'] });
  assert.strictEqual(early.status, 'not started');
  assert.deepStrictEqual([early.days, early.through], [[], '']);
  assert.deepStrictEqual(early.newMarks.map(m => m.kind), ['quiz'], 'a quiz day is still saved');
});

test('pace: a second run with the first run\'s marks gives the same rows and no new marks', () => {
  const a = core(), b = core({ hist: { marks: a.newMarks, through: a.through } });
  assert.deepStrictEqual(b.days, a.days);
  assert.deepStrictEqual(b.newMarks, []);
  assert.deepStrictEqual(b.now, a.now);
  // later the same day, with one more session: the frozen figures stay and only today's numbers move
  const s = SESS(); s['2031-03-11'] = 2;
  const c = core({ sessions: s, packs: 38, hist: { marks: a.newMarks, through: a.through } });
  assert.strictEqual(c.newMarks.length, 0);
  assert.deepStrictEqual([c.days[8].sessions, c.days[8].owed, c.now.owedToday], [2, 1, 1]);
  assert.deepStrictEqual(c.days.slice(0, 8), a.days.slice(0, 8));
  // marks keyed by date, kind and line are never made twice, even if the watermark is lost
  const lost = core({ hist: { marks: a.newMarks, through: '' } });
  assert.deepStrictEqual(lost.newMarks, []);
  assert.deepStrictEqual(lost.days, a.days);
});

test('pace: the pile pays oldest first, shows in the block, and a cure of 0 snaps at the close of the day', () => {
  const a = core({ today: '2031-03-04', sessions: { '2031-03-03': 1, '2031-03-04': 4 }, packs: 59, answers: [], quiz: [] });
  assert.deepStrictEqual(a.now.pile, [['2031-03-03', '2031-03-05', 1]]);
  assert.deepStrictEqual([a.now.pileTotal, a.days[1].paid, a.now.owedToday], [1, 1, 0]);
  const b = core({ today: '2031-03-04', sessions: { '2031-03-03': 1, '2031-03-04': 3 }, packs: 60, answers: [], quiz: [] });
  assert.deepStrictEqual([b.now.pile, b.now.owedToday], [[['2031-03-03', '2031-03-05', 2]], 0], 'today never opens arrears');
  const st = PS(); st.cure = 0;
  const c = core({ st, today: '2031-03-05', sessions: { '2031-03-03': 1, '2031-03-04': 3 }, packs: 60, answers: [], quiz: [] });
  assert.deepStrictEqual(c.days.map(d => [d.opened, d.snapped, d.pile]), [[2, 2, 0], [1, 1, 0], [0, 0, 0]]);
  assert.deepStrictEqual(c.days.map(d => d.marks), ['start', 'snap', 'snap'], 'each snap re-bases the next day');
});

test('pace: a run split in two at any day gives the same days and marks as one run', () => {
  const full = core(), key = m => [m.date, m.kind, m.line, m.p, m.finish].join('|');
  for (let c = 3; c <= 10; c++) {
    const day = '2031-03-' + String(c).padStart(2, '0'), sess = {};
    let used = 0;
    Object.keys(SESS()).forEach(d => { if (d <= day) { sess[d] = SESS()[d]; used += sess[d]; } });
    const one = core({ today: day, sessions: sess, packs: 64 - used, answers: [], quiz: ['2031-03-09'].filter(q => q <= day) });
    const two = core({ hist: { marks: one.newMarks, through: one.through } });
    assert.deepStrictEqual(two.days, full.days, 'split at ' + day);
    assert.deepStrictEqual(one.newMarks.concat(two.newMarks).map(key).sort(), full.newMarks.map(key).sort(), 'marks, split at ' + day);
    assert.deepStrictEqual(two.now.pile, []);
  }
});

test('pace: a changed finish-by date re-bases both lines once, today', () => {
  const a = core(), st = PS(); st.laterBy = '2031-04-06';
  const b = core({ st, hist: { marks: a.newMarks, through: a.through } });
  const d = b.newMarks.filter(m => m.kind === 'dates');
  assert.deepStrictEqual(d.map(m => [m.date, m.line, m.finish]), [[TODAY, 'both', '2031-04-06/2031-03-23']]);
  assert.strictEqual(b.days[8].marks, 'dates');
  const c = core({ st, hist: { marks: a.newMarks.concat(b.newMarks), through: b.through } });
  assert.deepStrictEqual(c.newMarks, []);
  assert.deepStrictEqual(c.days, b.days);
});

test('pace: the weekly rule never raises the minimum line and waits for an empty pile', () => {
  // behind the line on the re-base day: the minimum keeps its line, the target re-bases
  const s = { '2031-03-03': 3, '2031-03-04': 3, '2031-03-05': 3, '2031-03-06': 3, '2031-03-07': 3, '2031-03-08': 1 };
  const r = core({ sessions: s, packs: 64 - 16 + 0, today: '2031-03-10', answers: [] });
  assert.ok(!r.newMarks.some(m => m.kind === 'weekly' && m.line === 'min'));
  assert.ok(r.newMarks.some(m => m.kind === 'weekly' && m.line === 'target'));
  // a pile that is not empty also blocks it
  const t = { '2031-03-09': 0, '2031-03-10': 9 };
  const p = core({ sessions: t, packs: 55, today: '2031-03-10', answers: [] });
  assert.ok(!p.newMarks.some(m => m.kind === 'weekly' && m.line === 'min'));
});

test('pace: done when no packs are left; settings problems give a status and no ledger', () => {
  const d = core({ packs: 0 });
  assert.deepStrictEqual([d.status, d.now.owedToday, d.now.minToday, d.now.targetToday], ['done', 0, 0, 0]);
  const st = PS(); st.start = null; st.cure = null; st.w = [3, null, 0];
  const m = core({ st });
  assert.strictEqual(m.status, 'needs settings: Start date, Weight Saturday, Cure days');
  assert.deepStrictEqual([m.days, m.newMarks, m.missing.length], [[], [], 3]);
  const off = PS(); off.on = false;
  assert.strictEqual(core({ st: off }).status, 'off');
  const b = PS(); b.w = [0, 0, 0];
  assert.strictEqual(core({ st: b }).status, 'bad settings');
  const e = PS(); e.laterBy = '2031-03-01';
  assert.strictEqual(core({ st: e }).status, 'bad settings');
  assert.strictEqual(core({ packs: null }).status, 'needs curriculum');
  assert.strictEqual(core({ packs: '' }).status, 'needs curriculum');
  const bk = PS(); bk.booked = null;
  assert.strictEqual(core({ st: bk }).status, 'needs settings: Earlier window booked');
  const dw = PS(); dw.dow = null;
  assert.strictEqual(core({ st: dw }).status, 'needs settings: Re-base weekday');
});

test('pace: keep flags decide whether the longest run and the month count show after a reset', () => {
  const st = PS(); st.keepLongest = false; st.keepMonth = false;
  const r = core({ st, today: '2031-03-13', answers: [], quiz: [] });
  assert.deepStrictEqual([r.now.streak, r.now.longestStreak, r.now.keptThisMonth], [0, null, null]);
  const ok = core({ today: '2031-03-13', answers: [], quiz: [] });
  assert.deepStrictEqual([ok.now.streak, ok.now.longestStreak, ok.now.keptThisMonth], [0, 6, 7]);
  const alive = core({ st });
  assert.deepStrictEqual([alive.now.longestStreak, alive.now.keptThisMonth], [9, 9]);
});

test('pace: the core is fast on a 2,000-row log over 400 days and makes no Apps Script calls', () => {
  const today = '2032-04-15', start = PC.ymdAdd_(today, -399), sess = {}, answers = [];
  for (let i = 0; i < 400; i++) { const d = PC.ymdAdd_(start, i); if (i % 3) sess[d] = 1 + (i % 4); for (let j = 0; j < 5; j++) answers.push(d); }
  const st = PS(); st.start = start; st.laterBy = PC.ymdAdd_(today, 60); st.earlierBy = PC.ymdAdd_(today, 20); st.decideBy = PC.ymdAdd_(today, 30);
  assert.strictEqual(answers.length, 2000);
  const t0 = process.hrtime.bigint();
  const r = plain(PC.paceCompute_(st, sess, [], 700, today, { marks: [], through: '' }, answers));
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  assert.strictEqual(r.days.length, 400);
  assert.ok(ms < 100, ms + ' ms');
  const again = plain(PC.paceCompute_(st, sess, [], 700, today, { marks: r.newMarks, through: r.through }, answers));
  assert.deepStrictEqual(again.days, r.days);
  const src = PC.paceCompute_.toString();
  assert.ok(!/SpreadsheetApp|Utilities|Session|PropertiesService|sheet_\(|nowText_|fmt_|tz_\(|new Date\(\)/.test(src));
});

test('pace: settings are read by label; blanks take only the structural defaults', () => {
  const rows = [['Setting', 'Value', 'Note'], ['Weight weekday', 3, ''], ['Weight Saturday', '1', ''], ['Weight Sunday', 0, ''], ['Cure days', 2, ''], ['Pace on', 'Yes', ''],
    ['Start date', '2031-03-03', ''], ['Later window finish by', new Date('2031-03-29T16:00:00Z'), ''], ['Earlier window finish by', '2031-03-23', ''], ['Earlier window decide by', '2031-03-31', ''],
    ['Earlier window booked', 'No', ''], ['Done statuses', ' Learned ,Mastered', '']];
  const st = plain(PC.paceParse_(rows));
  assert.deepStrictEqual(st, { on: true, start: '2031-03-03', laterBy: '2031-03-30', earlierBy: '2031-03-23', decideBy: '2031-03-31', booked: false, w: [3, 1, 0], cure: 2, dow: 1, done: 'Learned ,Mastered', keepLongest: true, keepMonth: true });
  const bad = plain(PC.paceParse_([['Re-base weekday', 'Someday'], ['Cure days', '2.5'], ['Weight weekday', -1], ['Pace on', 'maybe']]));
  assert.deepStrictEqual([bad.dow, bad.cure, bad.w[0], bad.on], [null, null, null, false]);
  assert.strictEqual(plain(PC.paceParse_([['Re-base weekday', 'wednesday']])).dow, 3);
  assert.strictEqual(plain(PC.paceParse_([['Keep longest after reset', 'no'], ['Keep month count after reset', 'No']])).keepLongest, false);
});

/* ---- the sheet side ---- */

const BASE_SET = { 'Pace on': 'yes', 'Start date': '2031-03-03', 'Later window finish by': '2031-03-30', 'Earlier window finish by': '2031-03-23', 'Earlier window decide by': '2031-03-31',
  'Earlier window booked': 'no', 'Weight weekday': 3, 'Weight Saturday': 1, 'Weight Sunday': 0, 'Cure days': 2, 'Re-base weekday': 'Mon', 'Done statuses': 'Learned, Mastered' };
const asDate = ymd => new Date(Date.parse(ymd + 'T00:00:00Z') - 8 * 3600 * 1000); // midnight in the test zone
function setPace(env, vals) {
  const sh = env.state.sheets['Pace Settings'];
  Object.keys(vals).forEach(label => { const i = sh.rows.findIndex(r => r[0] === label); assert.ok(i > 0, label); sh.rows[i][1] = vals[label]; });
}
function paceWorld(o) {
  o = Object.assign({ now: '2031-03-11T04:00:00Z', sessions: SESS(), quiz: ['2031-03-09'], answers: ['2031-03-11'], packs: 40, set: BASE_SET, dates: 'text' }, o || {});
  const env = fresh({ now: new Date(o.now), sheetTz: o.sheetTz });
  ['Lesson Progress', 'Lesson Log', 'Lesson Quizzes'].forEach(n => { env.state.sheets[n].rows.length = 0; });
  const D = o.dates === 'objects' ? asDate : x => x;
  let n = 0; const prog = [['ID', 'Topic', 'Outcome (short)', 'Status', 'Step', 'Learned on', 'Reviews correct', 'Next review', 'Misses', 'Notes', 'Updated']];
  Object.keys(o.sessions).forEach(d => { for (let i = 0; i < o.sessions[d]; i++) prog.push(['1.1.' + (++n), 'T', 'O', 'Learned', '6', D(d), 0, '', 0, '', '']); });
  (o.extraProgress || []).forEach(r => prog.push(r));
  env.seed('Lesson Progress', prog);
  env.seed('Lesson Log', [['Date', 'ID', 'Kind', 'Result', 'Lane', 'Note', 'Event ID', 'Picked']].concat(o.answers.map((d, i) => [D(d), '1.1.1', 'review', 'correct', 'A', '', 'ev' + i, ''])));
  env.seed('Lesson Quizzes', [['Module ID', 'Topic', 'Module', 'Bank questions', 'Status', 'Last score %', 'Correct', 'Attempted on', 'Notes', 'Updated']].concat(o.quiz.map((d, i) => ['1.' + (i + 1), 'T', 'M', 10, 'Cleared', 80, 8, D(d), '', ''])));
  if (o.packs !== null) { env.set('Curriculum', 2, 2, o.packs); env.nameRange('CurrPacksLeft', 'Curriculum', 2, 2); }
  const set = Object.assign({}, o.set);
  if (o.dates === 'objects') ['Start date', 'Later window finish by', 'Earlier window finish by', 'Earlier window decide by'].forEach(k => { if (set[k]) set[k] = asDate(set[k]); });
  setPace(env, set);
  return env;
}
const daysOf = env => env.rows('Pace Days').slice(1);
const asRows = r => r.days.map(d => [d.date, d.min, d.target === null ? '' : d.target, d.sessions, d.met, d.owed, d.paid, d.opened, d.snapped, d.pile, d.kept ? 'yes' : '', d.quiz ? 'yes' : '', d.streak, d.marks]);

test('pace: setup creates the four tabs with labels and no values, and never overwrites a value', () => {
  const env = fresh();
  assert.deepStrictEqual(env.rows('Pace Settings')[0], ['Setting', 'Value', 'Note']);
  const labels = env.rows('Pace Settings').slice(1).map(r => r[0]);
  assert.deepStrictEqual(labels, ['Pace on', 'Start date', 'Later window finish by', 'Earlier window finish by', 'Earlier window decide by', 'Earlier window booked', 'Weight weekday', 'Weight Saturday', 'Weight Sunday',
    'Cure days', 'Re-base weekday', 'Done statuses', 'Keep longest after reset', 'Keep month count after reset']);
  assert.ok(env.rows('Pace Settings').slice(1).every(r => r[1] === '' && r[2].length > 10));
  assert.ok(env.rows('Pace Settings').slice(1).every(r => !/\d{4}-\d\d-\d\d/.test(r[2])), 'no example dates in the notes');
  assert.deepStrictEqual(env.rows('Pace Days'), [['Date', 'Min due', 'Target due', 'Sessions', 'Met', 'Owed', 'Paid to pile', 'Opened', 'Snapped', 'Pile after', 'Kept', 'Quiz', 'Streak after', 'Marks']]);
  assert.strictEqual(env.rows('Pace Marks')[0].length, 13);
  assert.strictEqual(env.rows('Pace Marks')[0][3], 'Packs left (raw)');
  const now = env.rows('Pace Now');
  assert.deepStrictEqual(now.slice(1).map(r => r[0]), ['Status', 'Today', 'Owed today', 'Min today', 'Target today', 'Pile total', 'Pile', 'Streak', 'Streak at risk', 'Longest streak', 'Days kept this month',
    'Min rate', 'Target rate', 'Target on', 'Later window days left', 'Earlier window days left', 'Behind later line', 'Behind earlier line', 'Last re-base', 'Decided through', 'Updated', 'Hash']);
  assert.ok(now.slice(1).every(r => !r[1]));
  setPace(env, { 'Cure days': 7, 'Pace on': 'yes' });
  env.state.sheets['Pace Now'].rows[1][1] = 'kept';
  env.ctx.setup();
  assert.strictEqual(env.state.sheets['Pace Settings'].rows[10][1], 7);
  assert.strictEqual(env.state.sheets['Pace Now'].rows[1][1], 'kept');
  assert.strictEqual(env.rows('Pace Settings').length, 15);
  // a settings tab that already has some labels in another order keeps its rows and gets the rest
  const e2 = makeEnv(); e2.seed('Pace Settings', [['Setting', 'Value', 'Note'], ['Cure days', 5, 'mine'], ['', '', ''], ['Pace on', 'yes', '']]);
  e2.ctx.ensurePaceTabs_();
  const rows = e2.state.sheets['Pace Settings'].rows;
  assert.deepStrictEqual([rows[1][0], rows[1][1], rows[1][2], rows[3][1]], ['Cure days', 5, 'mine', 'yes']);
  assert.strictEqual(rows.filter(r => r[0] === 'Cure days').length, 1);
  assert.strictEqual(rows.filter(r => r[0] === 'Pace on').length, 1);
  assert.strictEqual(e2.rows('Pace Settings').length, 15);
});

test('pace: the wrapper reads the sheet, writes Days, Marks and Now, and matches the core', () => {
  const env = paceWorld();
  env.resetCalls();
  const now = plain(env.ctx.paceRun_());
  assert.ok(env.state.calls.reads <= 7 && env.state.calls.writes <= 3, JSON.stringify(env.state.calls));
  assert.strictEqual(env.state.flushes, 1);
  const exp = core();
  assert.deepStrictEqual(daysOf(env), asRows(exp));
  assert.strictEqual(now.status, 'ok');
  const marks = env.rows('Pace Marks').slice(1);
  assert.deepStrictEqual(marks.map(r => [r[0], r[1], r[2]]), [['2031-03-03', 'start', 'both'], ['2031-03-06', 'snap', 'both'], ['2031-03-10', 'weekly', 'min'], ['2031-03-10', 'weekly', 'target'], ['2031-03-09', 'quiz', '-']]);
  assert.deepStrictEqual(marks[1].slice(3, 11), [56, 56, '2031-03-30/2031-03-23', 3, 4, 1, 1.02, 1]);
  assert.deepStrictEqual(marks[2].slice(3, 11), [44, 44, '2031-03-30', 3, 3, 1.02, 0.92, '']);
  assert.ok(/^2031-03-11 12:00:00$/.test(marks[0][12]));
  const r = env.post({ action: 'pace' });
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(Object.keys(r.data), ['status', 'today', 'owedToday', 'minToday', 'targetToday', 'pileTotal', 'pile', 'streak', 'streakAtRisk', 'longestStreak', 'keptThisMonth', 'minRate', 'targetRate', 'targetOn',
    'laterDaysLeft', 'earlierDaysLeft', 'behindLater', 'behindEarlier', 'lastRebase', 'decidedThrough', 'updated', 'hash']);
  const d = r.data;
  assert.deepStrictEqual([d.status, d.today, d.owedToday, d.minToday, d.targetToday, d.pileTotal, d.pile, d.streak, d.streakAtRisk, d.longestStreak, d.keptThisMonth],
    ['ok', TODAY, 3, 3, 4, 0, [], 9, false, 9, 9]);
  assert.deepStrictEqual([d.minRate, d.targetRate, d.targetOn, d.laterDaysLeft, d.earlierDaysLeft, d.behindLater, d.behindEarlier, d.decidedThrough], [0.92, 1.38, true, 20, 13, 2, 5, TODAY]);
  assert.deepStrictEqual(d.lastRebase, { date: '2031-03-10', kind: 'weekly', before: 3, after: 3 });
  assert.ok(/^2031-03-11 12:00:00$/.test(d.updated) && /^[0-9a-f]{32}$/.test(d.hash));
});

test('pace: a second run changes nothing, writes only Pace Now, and leaves Days untouched', () => {
  const env = paceWorld();
  env.ctx.paceRun_();
  const days = JSON.stringify(env.state.sheets['Pace Days']), marks = JSON.stringify(env.state.sheets['Pace Marks']);
  env.resetCalls();
  env.ctx.paceRun_();
  assert.strictEqual(env.state.calls.writes, 1, 'only the Pace Now column');
  assert.ok(env.state.calls.reads <= 7);
  assert.strictEqual(JSON.stringify(env.state.sheets['Pace Days']), days);
  assert.strictEqual(JSON.stringify(env.state.sheets['Pace Marks']), marks);
  assert.strictEqual(env.rows('Pace Marks').length, 6);
  // a new session changes Days and writes it again; the old marks stay
  env.append('Lesson Progress', ['1.1.90', 'T', 'O', 'Learned', '6', '2031-03-11', 0, '', 0, '', '']);
  env.set('Curriculum', 2, 2, 39);
  env.resetCalls();
  env.ctx.paceRun_();
  assert.strictEqual(env.state.calls.writes, 2);
  assert.strictEqual(daysOf(env)[8][3], 1);
  assert.strictEqual(daysOf(env)[8][5], 2);
  assert.strictEqual(env.rows('Pace Marks').length, 6);
});

test('pace: the same figures come out when sheet dates are Date objects', () => {
  const env = paceWorld({ dates: 'objects' });
  env.ctx.paceRun_();
  assert.deepStrictEqual(daysOf(env), asRows(core()));
  assert.strictEqual(env.post({ action: 'pace' }).data.today, TODAY);
  assert.strictEqual(env.rows('Pace Marks').length, 6);
  env.ctx.paceRun_();
  assert.strictEqual(env.rows('Pace Marks').length, 6);
});

test('pace: a pack ID on two Progress rows counts once, at its earliest date; repeated log days count once', () => {
  const env = paceWorld({ answers: ['2031-03-11', '2031-03-11', '2031-03-11'], extraProgress: [['1.1.1', 'T', 'O', 'Mastered', '6', '2031-03-09', 0, '', 0, '', ''], ['1.1.2', 'T', 'O', 'Learned', '6', '2031-03-08', 0, '', 0, '', ''],
    ['1.1.95', 'T', 'O', 'Learned', '6', '', 0, '', 0, '', ''], ['1.1.96', 'T', 'O', 'In progress', '3', '2031-03-09', 0, '', 0, '', '']] });
  env.ctx.paceRun_();
  const days = daysOf(env);
  assert.deepStrictEqual(days.map(r => r[3]), [1, 4, 3, 4, 6, 2, 0, 4, 0], 'the session count per day is unchanged');
  assert.strictEqual(env.post({ action: 'pace' }).data.streak, 9);
  // an earlier second date moves the session
  const e2 = paceWorld({ extraProgress: [['1.1.1', 'T', 'O', 'Learned', '6', '2031-03-02', 0, '', 0, '', '']] });
  e2.ctx.paceRun_();
  assert.deepStrictEqual(daysOf(e2).map(r => r[3]).slice(0, 3), [0, 4, 3]);
});

test('pace: done statuses come from the settings, else from the Curriculum tab, else from the script list', () => {
  const set = Object.assign({}, BASE_SET); delete set['Done statuses'];
  const env = paceWorld({ set });
  env.set('Curriculum', 13, 18, 'Learned, Mastered');
  env.ctx.paceRun_();
  assert.deepStrictEqual(daysOf(env), asRows(core()));
  env.resetCalls();
  env.ctx.paceRun_();
  assert.ok(env.state.calls.reads <= 8, 'one extra read when the statuses come from the Curriculum tab: ' + env.state.calls.reads);
  const e2 = paceWorld({ set });
  e2.ctx.paceRun_();
  assert.deepStrictEqual(daysOf(e2), asRows(core()), 'the script list covers Learned and Mastered');
  const e3 = paceWorld({ set });
  e3.set('Curriculum', 13, 18, 'Mastered');
  e3.ctx.paceRun_();
  assert.notDeepStrictEqual(daysOf(e3), asRows(core()));
});

test('pace: the day flips at midnight in the sheet time zone', () => {
  const a = paceWorld({ now: '2031-03-11T15:59:00Z' });
  a.ctx.paceRun_();
  assert.strictEqual(a.post({ action: 'pace' }).data.today, '2031-03-11');
  assert.strictEqual(daysOf(a).length, 9);
  const b = paceWorld({ now: '2031-03-11T16:01:00Z' });
  b.ctx.paceRun_();
  assert.strictEqual(b.post({ action: 'pace' }).data.today, '2031-03-12');
  assert.strictEqual(daysOf(b).length, 10);
  assert.strictEqual(daysOf(b)[9][0], '2031-03-12');
  const c = paceWorld({ sheetTz: 'Other/Zone' });
  c.ctx.paceRun_();
  assert.ok(/time zones differ/.test(c.post({ action: 'pace' }).data.status));
  assert.ok(/^ok/.test(c.post({ action: 'pace' }).data.status));
});

test('pace: off, missing settings and a missing curriculum cell write the status and nothing else', () => {
  const off = paceWorld({ set: Object.assign({}, BASE_SET, { 'Pace on': '' }) });
  off.resetCalls();
  off.ctx.paceRun_();
  assert.strictEqual(off.state.calls.writes, 1);
  assert.strictEqual(off.rows('Pace Now')[1][1], 'off');
  assert.strictEqual(off.rows('Pace Days').length, 1);
  assert.strictEqual(off.rows('Pace Marks').length, 1);
  const miss = paceWorld({ set: { 'Pace on': 'yes', 'Cure days': 2 } });
  miss.ctx.paceRun_();
  assert.strictEqual(miss.rows('Pace Now')[1][1], 'needs settings: Start date, Later window finish by, Earlier window finish by, Earlier window decide by, Earlier window booked, Weight weekday, Weight Saturday, Weight Sunday');
  assert.strictEqual(miss.rows('Pace Days').length, 1);
  const cur = paceWorld({ packs: null });
  cur.ctx.paceRun_();
  assert.strictEqual(cur.rows('Pace Now')[1][1], 'needs curriculum');
  assert.strictEqual(cur.rows('Pace Days').length, 1);
  const blank = paceWorld({ packs: '' });
  blank.ctx.paceRun_();
  assert.strictEqual(blank.rows('Pace Now')[1][1], 'needs curriculum');
  const early = paceWorld({ now: '2031-03-01T04:00:00Z', quiz: ['2031-02-27'], sessions: {}, answers: [] });
  early.ctx.paceRun_();
  assert.strictEqual(early.rows('Pace Now')[1][1], 'not started');
  assert.deepStrictEqual(early.rows('Pace Marks').slice(1).map(r => [r[0], r[1]]), [['2031-02-27', 'quiz']]);
});

test('pace: a sync runs it, a pace error never breaks the sync, and pull is unchanged', () => {
  const env = paceWorld();
  const pulled = env.post({ action: 'pull' });
  assert.strictEqual(env.rows('Pace Days').length, 1, 'a pull does not run the ledger');
  assert.ok(!('pace' in pulled.data));
  const r = env.post({ action: 'push', device: 'iPhone', events: [ev('p1aaaaaa', { date: '2031-03-11' })] });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.merged.events, 1);
  assert.strictEqual(env.rows('Pace Days').length, 10);
  assert.strictEqual(env.rows('Pace Now')[1][1], 'ok');
  assert.deepStrictEqual(Object.keys(r.data).sort(), Object.keys(pulled.data).concat(['merged']).sort());
  // a failure inside the ledger goes to the status cell
  const bad = paceWorld();
  delete bad.state.sheets['Pace Marks'];
  const r2 = bad.post({ action: 'push', events: [ev('p2aaaaaa', { date: '2031-03-11' })] });
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(r2.data.merged.events, 1);
  assert.ok(/^error: Missing tab: Pace Marks/.test(bad.rows('Pace Now')[1][1]), bad.rows('Pace Now')[1][1]);
  // and so does a missing settings tab, even with Pace Now out of reach
  const worse = paceWorld();
  delete worse.state.sheets['Pace Settings']; delete worse.state.sheets['Pace Now'];
  assert.strictEqual(worse.post({ action: 'push', events: [] }).ok, true);
});

test('pace: the action is read only, sits behind the key check, and the menu item runs the ledger', () => {
  const env = paceWorld();
  const wrong = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'nope', action: 'pace' }) } }).text);
  assert.deepStrictEqual([wrong.ok, wrong.auth], [false, true]);
  env.resetCalls();
  const r = env.post({ action: 'pace' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.status, '');
  assert.strictEqual(env.state.calls.writes, 0, 'nothing was written');
  assert.strictEqual(env.state.calls.reads, 1);
  assert.strictEqual(env.state.flushes, 0);
  let shown = null;
  env.ctx.dialog_ = (title, html) => { shown = [title, html]; };
  env.ctx.paceFromMenu();
  assert.strictEqual(shown[0], 'Pace');
  assert.ok(/Status: ok/.test(shown[1]) && /Owed today: 3/.test(shown[1]), shown[1]);
  assert.strictEqual(env.rows('Pace Days').length, 10);
  assert.strictEqual(env.post({ action: 'pace' }).data.owedToday, 3);
  assert.strictEqual(env.state.triggers.length, 0, 'no trigger is created');
});

test('pace: the added code uses none of the services Apps Script lacks, and no random numbers', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const block = src.slice(src.indexOf('/* ---------- pace ledger ---------- */'), src.indexOf('/* ---------- web app ---------- */'));
  assert.ok(block.length > 5000);
  assert.deepStrictEqual(block.match(/\b(URL|TextEncoder|TextDecoder|crypto|Buffer|atob|btoa|fetch|setTimeout|setInterval|Math\.random)\b/g), null);
  assert.deepStrictEqual(block.match(/\b(let|const|class)\s|=>|`|[A-Za-z0-9_)\]]\s*\*\*\s*[A-Za-z0-9_(]|\?\.|\?\?|\.\.\./g), null);
});

/* ---- app screens: the board action ---- */

const ROLL_HEAD = ['Level', 'ID', 'Volume', 'Topic', 'Name', '2027 status', '2027 class', 'Outcomes', 'Packs built', 'Packs expected', 'Packs done', 'Packs left', 'Done %', 'Estimated share'];
const LETTERS = 'ABCDEFGHIJ'.split('');
// Seeds Curriculum Rollup (Topic A..J, each followed by its modules), the totals block Q1:R15 and statement text in A2:O3 that must never be sent.
function curriculumWorld(env, o) {
  o = Object.assign({ head: ROLL_HEAD, pct: () => 0.5, est: () => 0.4, perTopic: 2, noteLen: 0, nameLen: 0, topics: 10, totals: true }, o || {});
  const long = (t, n) => (n ? (t + ' ').repeat(Math.ceil(n / (t.length + 1))).slice(0, n) : t);
  const rec = [];
  LETTERS.slice(0, o.topics).forEach((L, i) => {
    const n = i + 1;
    rec.push({ 'Level': 'Topic', 'ID': 'V' + n, 'Volume': 'Vol ' + n, 'Topic': 'Topic ' + L, 'Name': long('Topic ' + L, o.nameLen), '2027 status': long('Note for Topic ' + L, o.noteLen), '2027 class': 'Core', 'Outcomes': 10, 'Packs built': 8, 'Packs expected': 6, 'Packs done': 3, 'Packs left': 3, 'Done %': o.pct(i), 'Estimated share': o.est(i) });
    for (let m = 1; m <= o.perTopic; m++) rec.push({ 'Level': 'Module', 'ID': n + '.' + m, 'Volume': 'Vol ' + n, 'Topic': 'Topic ' + L, 'Name': long('Module ' + L + m, o.nameLen), '2027 status': 'Module note', '2027 class': 'Core', 'Outcomes': 5, 'Packs built': 4, 'Packs expected': 3, 'Packs done': 1, 'Packs left': 2, 'Done %': o.pct(i), 'Estimated share': o.est(i) });
    if (n === 4) rec.push({ 'Level': 'Module', 'ID': '4.10', 'Volume': 'Vol 4', 'Topic': 'Topic D', 'Name': 'Module D10', '2027 status': '', '2027 class': 'Core', 'Outcomes': 2, 'Packs built': 2, 'Packs expected': 2, 'Packs done': 0, 'Packs left': 2, 'Done %': 0, 'Estimated share': 0 });
  });
  rec.splice(2, 0, { 'Level': 'Note', 'ID': 'x', 'Packs expected': 99 }, { 'Level': 'Module', 'ID': '', 'Packs expected': 98 });
  const rows = [o.head].concat(rec.map(r => o.head.map(h => { const k = Object.keys(r).find(x => x.toLowerCase() === h.trim().replace(/\s+/g, ' ').toLowerCase()); return k ? r[k] : 'x'; })));
  env.state.sheets['Curriculum Rollup'] = { name: 'Curriculum Rollup', rows: [], max: 50, frozen: 0 };
  env.seed('Curriculum Rollup', rows);
  if (o.totals) {
    [['Outcomes', 120], ['Modules', 30], ['Topics', 10], ['Packs built', 90], ['Outcomes with packs', 80], ['Packs done', 33], ['Estimate ratio (packs per outcome)', 1.25], ['Packs expected', 150], ['Packs left', 117],
      ['Estimated share of expected', 0.22], ['Edition', 'Edition label that is much longer than forty characters in all'], ['Unmapped pack IDs', 'Z9.9.9, Z9.9.8'], ['Done statuses', 'Learned, Mastered'], ['Unmapped progress IDs', 3], ['Private figure', 999]]
      .forEach((r, i) => { env.set('Curriculum', i + 1, 17, r[0]); env.set('Curriculum', i + 1, 18, r[1]); });
  }
  env.set('Curriculum', 2, 1, 'SENTINEL-OUTCOME statement one'); env.set('Curriculum', 3, 5, 'SENTINEL-OUTCOME statement two'); env.set('Curriculum', 3, 15, 'SENTINEL-OUTCOME statement three');
  return env;
}
const boardOf = (env, extra) => env.post(Object.assign({ action: 'board' }, extra || {}));
const topicsOf = r => r.data.curriculum.rows.filter(x => x.level === 'Topic');
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);

test('board: one call returns pace, settings, done statuses, marks and curriculum; nothing is written without refresh', () => {
  const env = paceWorld();
  env.ctx.paceRun_();
  curriculumWorld(env);
  const flushes = env.state.flushes;
  env.resetCalls();
  const r = boardOf(env);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(env.state.calls.writes, 0, 'zero writes');
  assert.strictEqual(env.state.flushes, flushes);
  assert.deepStrictEqual(Object.keys(r.data).sort(), ['curriculum', 'doneStatuses', 'marks', 'notes', 'now', 'pace', 'refreshed', 'settings', 'today', 'tz', 'version']);
  assert.strictEqual(r.data.version, '1.3.0');
  assert.strictEqual(typeof r.data.tz, 'string');
  assert.strictEqual(r.data.tz, env.state.sheetTz || env.state.tz, 'the spreadsheet time zone');
  assert.strictEqual(r.data.today, '2031-03-11');
  assert.strictEqual(r.data.refreshed, false);
  assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(r.data.now));
  assert.deepStrictEqual(r.data.pace, Object.assign(plain(env.ctx.paceBlock_()), { sessionsToday: 0 }));
  assert.strictEqual(r.data.pace.status, 'ok');
  assert.deepStrictEqual(r.data.settings, { on: true, start: '2031-03-03', laterBy: '2031-03-30', laterOpens: '2031-03-31', earlierBy: '2031-03-23', earlierOpens: '2031-03-24', decideBy: '2031-03-31', booked: false });
  assert.deepStrictEqual(r.data.doneStatuses, ['learned', 'mastered']);
  assert.ok(r.data.marks.length > 0);
  assert.deepStrictEqual(Object.keys(r.data.marks[0]), ['date', 'kind', 'line', 'p', 'pi', 'finish', 'before', 'after', 'rateBefore', 'rateAfter', 'snapped', 'note']);
  assert.deepStrictEqual(Object.keys(r.data.curriculum), ['rows', 'totals']);
  assert.strictEqual(r.data.curriculum.rows.length, 31);
  assert.strictEqual(topicsOf(r).length, 10);
  assert.deepStrictEqual(r.data.curriculum.rows[0], { level: 'Topic', id: 'V1', vol: 'Vol 1', topic: 'Topic A', name: 'Topic A', cls: 'Core', note: 'Note for Topic A', outcomes: 10, built: 8, expected: 6, done: 3, left: 3, pct: 0.5, est: 0.4 });
  assert.deepStrictEqual(r.data.notes, { pace: '', settings: '', marks: '', curriculum: '', totals: '' });
});

test('board: refresh runs the ledger first and only then', () => {
  const env = paceWorld();
  curriculumWorld(env);
  const a = boardOf(env);
  assert.strictEqual(env.rows('Pace Days').length, 1, 'no refresh, no ledger');
  assert.strictEqual(a.data.pace.status, '');
  const sheets = Object.keys(env.state.sheets).sort();
  const b = boardOf(env, { refresh: true });
  assert.strictEqual(b.data.refreshed, true);
  assert.strictEqual(env.rows('Pace Days').length, 10, 'Pace Days fills from empty');
  assert.strictEqual(b.data.pace.status, 'ok');
  assert.strictEqual(b.data.pace.owedToday, 3);
  assert.ok(b.data.marks.length > 0);
  assert.deepStrictEqual(Object.keys(env.state.sheets).sort(), sheets, 'no new tab');
  const days = JSON.stringify(env.rows('Pace Days'));
  const c = boardOf(env, { refresh: true });
  assert.strictEqual(JSON.stringify(env.rows('Pace Days')), days, 'a second refresh changes no day row');
  assert.strictEqual(c.data.pace.owedToday, 3);
  assert.strictEqual(boardOf(env, { refresh: 'yes' }).data.refreshed, false, 'only true counts');
  // a ledger error does not break the call
  delete env.state.sheets['Pace Marks'];
  const d = boardOf(env, { refresh: true });
  assert.strictEqual(d.ok, true);
  assert.ok(/^Missing tab: Pace Marks/.test(d.data.notes.marks));
  assert.ok(/^error: Missing tab: Pace Marks/.test(env.rows('Pace Now')[1][1]));
});

test('board: sessionsToday comes from today\'s Pace Days row, else null', () => {
  const env = paceWorld();
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, null, 'no rows yet');
  env.ctx.paceRun_();
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, 0);
  const days = env.state.sheets['Pace Days'];
  const last = days.rows.length - 1;
  assert.strictEqual(days.rows[last][0], '2031-03-11');
  days.rows[last][3] = 5;
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, 5);
  days.rows[last][0] = asDate('2031-03-11');
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, 5, 'a date cell reads the same');
  days.rows[last][0] = '2031-03-10';
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, null, 'the last row is not today');
  days.rows[last][0] = '2031-03-11'; days.rows[last][3] = '';
  assert.strictEqual(boardOf(env).data.pace.sessionsToday, null, 'a blank count');
  delete env.state.sheets['Pace Days'];
  const gone = boardOf(env);
  assert.strictEqual(gone.ok, true);
  assert.strictEqual(gone.data.pace.sessionsToday, null);
  assert.strictEqual(gone.data.pace.status, 'ok');
});

test('board: rollup columns are found by header name in any order, with unknown columns, and optional ones may be missing', () => {
  const env = paceWorld();
  const shuffled = ['Mystery', ' Packs   Expected ', 'Done %', 'Name', 'ID', 'Extra', 'Level', 'Packs Done', '2027 Class', 'Topic', 'Estimated Share', 'Outcomes'];
  curriculumWorld(env, { head: shuffled, perTopic: 1, pct: i => (i === 0 ? 42 : (i === 1 ? 0.42 : (i === 2 ? '42%' : 0.5))), est: () => '40%' });
  let r = boardOf(env);
  assert.strictEqual(r.ok, true);
  const t = topicsOf(r);
  assert.deepStrictEqual(t.slice(0, 4).map(x => x.pct), [0.42, 0.42, 0.42, 0.5]);
  assert.strictEqual(t[0].est, 0.4);
  assert.strictEqual(t[0].expected, 6);
  assert.strictEqual(t[0].done, 3);
  assert.strictEqual(t[0].name, 'Topic A');
  assert.strictEqual(t[0].cls, 'Core');
  assert.strictEqual(t[0].vol, '', 'no Volume column');
  assert.strictEqual(t[0].note, '');
  assert.strictEqual(t[0].built, null);
  assert.strictEqual(t[0].left, null);
  assert.ok(r.data.curriculum.rows.some(x => x.id === '4.10' && x.level === 'Module'), '4.10 stays 4.10');
  assert.ok(!r.data.curriculum.rows.some(x => x.id === '4.1' && x.name === 'Module D10'));
  assert.ok(r.data.curriculum.rows.every(x => x.level === 'Topic' || x.level === 'Module') && r.data.curriculum.rows.every(x => x.id));
  // only the topic column, in lower case, and levels in any case
  const low = paceWorld();
  curriculumWorld(low, { head: ['level', 'id', 'topic', 'packs expected', 'packs done'] });
  low.state.sheets['Curriculum Rollup'].rows[1][0] = 'TOPIC';
  r = boardOf(low);
  assert.strictEqual(r.data.curriculum.rows[0].level, 'Topic');
  assert.strictEqual(r.data.curriculum.rows[0].topic, 'Topic A');
  assert.strictEqual(r.data.curriculum.rows[0].name, '');
  assert.strictEqual(r.data.curriculum.rows[0].pct, null);
});

test('board: missing rollup columns, tab or totals block give a note and never fail', () => {
  const miss = paceWorld();
  curriculumWorld(miss, { head: ROLL_HEAD.filter(h => h !== 'Packs Done' && h !== 'Packs done' && h !== 'ID') });
  let r = boardOf(miss);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.curriculum, null);
  assert.strictEqual(r.data.notes.curriculum, 'Curriculum Rollup is missing columns: id, packs done');
  assert.strictEqual(r.data.pace.status, '');
  const names = paceWorld();
  curriculumWorld(names, { head: ROLL_HEAD.filter(h => h !== 'Name' && h !== 'Topic') });
  assert.strictEqual(boardOf(names).data.notes.curriculum, 'Curriculum Rollup is missing columns: name or topic');
  const noTab = paceWorld();
  curriculumWorld(noTab);
  delete noTab.state.sheets['Curriculum Rollup'];
  r = boardOf(noTab);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.curriculum, null);
  assert.strictEqual(r.data.notes.curriculum, 'Missing tab: Curriculum Rollup');
  assert.deepStrictEqual(r.data.doneStatuses, ['learned', 'mastered']);
  const noTotals = paceWorld();
  curriculumWorld(noTotals, { totals: false });
  r = boardOf(noTotals);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.data.curriculum.rows.length, 31);
  assert.strictEqual(r.data.curriculum.totals, null);
  assert.ok(/^Curriculum totals were not found/.test(r.data.notes.totals), r.data.notes.totals);
  assert.strictEqual(r.data.notes.curriculum, '');
  const noCur = paceWorld();
  curriculumWorld(noCur);
  delete noCur.state.sheets['Curriculum'];
  r = boardOf(noCur);
  assert.strictEqual(r.data.curriculum.totals, null);
  assert.strictEqual(r.data.notes.totals, 'Missing tab: Curriculum');
  // every other part stands alone too
  const bare = paceWorld();
  ['Pace Now', 'Pace Marks', 'Pace Settings'].forEach(n => { delete bare.state.sheets[n]; });
  r = boardOf(bare);
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual([r.data.pace, r.data.settings, r.data.marks, r.data.doneStatuses], [null, null, [], []]);
  assert.deepStrictEqual([r.data.notes.pace, r.data.notes.settings, r.data.notes.marks], ['Missing tab: Pace Now', 'Missing tab: Pace Settings', 'Missing tab: Pace Marks']);
});

test('board: totals come only from whitelisted labels; outcome statements are never sent', () => {
  const env = paceWorld();
  curriculumWorld(env);
  const r = boardOf(env);
  assert.deepStrictEqual(r.data.curriculum.totals, { outcomes: 120, modules: 30, topics: 10, packsBuilt: 90, outcomesWithPacks: 80, packsDone: 33, ratio: 1.25, packsExpected: 150, packsLeft: 117,
    estShare: 0.22, edition: 'Edition label that is much longer than f', unmappedPacks: 2, unmappedProgress: 3 });
  const text = JSON.stringify(r.data);
  assert.ok(!text.includes('SENTINEL-OUTCOME'), 'statements stay in the sheet');
  assert.ok(!text.includes('Private figure') && !text.includes('999'));
  // Packs left falls back to the named range; counts come from numbers, lists, none and blanks
  const fb = paceWorld({ packs: 40 });
  curriculumWorld(fb);
  fb.state.sheets['Curriculum'].rows[8][16] = 'Something else';
  fb.state.sheets['Curriculum'].rows[11][17] = 'none';
  fb.state.sheets['Curriculum'].rows[13][17] = '';
  const t = boardOf(fb).data.curriculum.totals;
  assert.strictEqual(t.packsLeft, 40);
  assert.deepStrictEqual([t.unmappedPacks, t.unmappedProgress], [0, 0]);
  assert.strictEqual(t.packsExpected, 150);
  fb.state.sheets['Curriculum'].rows[11][17] = 'Z1.1.1 Z1.1.2,Z1.1.3';
  fb.state.sheets['Curriculum'].rows[13][17] = '0';
  const u = boardOf(fb).data.curriculum.totals;
  assert.deepStrictEqual([u.unmappedPacks, u.unmappedProgress], [3, 0]);
});

test('board: at most 60 marks, each line keeps its anchor, weekly ones dropped first, ascending', () => {
  const env = paceWorld();
  const head = env.state.sheets['Pace Marks'].rows[0];
  const row = (date, kind, note) => [date, kind, 'later', 40, 40, '2031-03-30', 3, 4, 1.5, 2, 0, note || '', '2031-03-11 12:00:00'];
  const rows = [head];
  for (let i = 0; i < 50; i++) rows.push(row(addDays('2031-04-01', i), i % 5 === 0 ? 'quiz' : 'snap', i === 7 ? 'n'.repeat(200) : ''));
  for (let i = 0; i < 30; i++) rows.push(row(addDays('2031-02-01', i * 3), 'weekly'));
  env.state.sheets['Pace Marks'].rows = rows;
  const r = boardOf(env);
  const marks = r.data.marks;
  assert.strictEqual(marks.length, 60);
  assert.strictEqual(marks.filter(m => m.kind === 'weekly').length, 10);
  assert.strictEqual(marks.filter(m => m.kind !== 'weekly').length, 50);
  const weeklyKept = rows.slice(51).slice(20).map(x => x[0]);
  assert.deepStrictEqual(marks.filter(m => m.kind === 'weekly').map(m => m.date), weeklyKept, 'the newest weekly marks');
  assert.deepStrictEqual(marks.map(m => m.date), marks.map(m => m.date).slice().sort());
  assert.strictEqual(marks.find(m => m.date === addDays('2031-04-01', 7)).note.length, 80);
  // 50 or fewer rows of all kinds are all sent; more than 60 non-weekly keep the newest 60
  env.state.sheets['Pace Marks'].rows = [head].concat(Array.from({ length: 70 }, (_, i) => row(addDays('2031-02-01', i), i < 5 ? 'weekly' : 'dates')));
  const m2 = boardOf(env).data.marks;
  assert.strictEqual(m2.length, 60);
  assert.strictEqual(m2[0].date, addDays('2031-02-01', 10));
  assert.ok(m2.every(m => m.kind === 'dates'));
  // 70 newer quiz marks never push out the one old start mark or the one weekly mark: each line keeps its anchor
  const qrow = (date, kind, line) => [date, kind, line, 40, 40, '2031-03-30', 3, 4, 1.5, 2, 0, '', '2031-03-11 12:00:00'];
  env.state.sheets['Pace Marks'].rows = [head, qrow('2031-01-05', 'start', 'min'), qrow('2031-01-06', 'weekly', 'target')]
    .concat(Array.from({ length: 70 }, (_, i) => qrow(addDays('2031-02-01', i), 'quiz', '-')));
  const m3 = boardOf(env).data.marks;
  assert.strictEqual(m3.length, 60);
  assert.ok(m3.some(m => m.kind === 'start' && m.line === 'min'), 'the old start mark is kept');
  assert.ok(m3.some(m => m.kind === 'weekly' && m.line === 'target'), 'the old weekly mark is kept');
  assert.strictEqual(m3.filter(m => m.kind === 'quiz').length, 58, 'the newest quiz marks fill the rest');
  assert.deepStrictEqual(m3.map(m => m.date), m3.map(m => m.date).slice().sort());
  env.state.sheets['Pace Marks'].rows = [head].concat(rows.slice(1, 11));
  assert.strictEqual(boardOf(env).data.marks.length, 10);
});

test('board: stays under the cap with 300 long rows and 200 marks; Pace Days is never sent', () => {
  const env = paceWorld();
  env.ctx.paceRun_();
  env.state.sheets['Pace Days'].rows.forEach((r, i) => { if (i > 0) r[13] = 'PACE-DAYS-SENTINEL'; });
  curriculumWorld(env, { perTopic: 29, topics: 10, nameLen: 400, noteLen: 2000 });
  const head = env.state.sheets['Pace Marks'].rows[0];
  env.state.sheets['Pace Marks'].rows = [head].concat(Array.from({ length: 200 }, (_, i) => [addDays('2030-01-01', i), i % 3 ? 'snap' : 'weekly', 'later', 40, 40, '2031-03-30', 3, 4, 1.5, 2, 0, 'x'.repeat(300), '2031-03-11 12:00:00']));
  const r = boardOf(env);
  const text = JSON.stringify(r.data);
  assert.ok(text.length < 350000, String(text.length));
  assert.ok(!text.includes('PACE-DAYS-SENTINEL'));
  assert.strictEqual(r.data.curriculum.rows.length, 300 - 2, '300 sheet rows were read, and the two junk rows are skipped');
  assert.ok(r.data.curriculum.rows.every(x => x.name.length <= 120 && x.topic.length <= 80 && x.vol.length <= 40 && x.cls.length <= 30 && x.note.length <= 600));
  assert.ok(r.data.curriculum.rows.some(x => x.level === 'Topic' && x.note.length === 600));
  assert.strictEqual(r.data.marks.length, 60);
  assert.ok(r.data.marks.every(m => m.note.length <= 80));
  // the guard: notes go first, then module rows, then marks down to 20
  env.ctx.BOARD_MAX_ = text.length - 1;
  const a = boardOf(env);
  assert.ok(a.data.curriculum.rows.every(x => x.note === ''));
  assert.ok(a.data.curriculum.rows.some(x => x.level === 'Module'));
  assert.strictEqual(a.data.marks.length, 60);
  const lenA = JSON.stringify(a.data).length;
  assert.ok(lenA < text.length);
  env.ctx.BOARD_MAX_ = lenA - 1;
  const b = boardOf(env);
  assert.ok(b.data.curriculum.rows.length > 0 && b.data.curriculum.rows.every(x => x.level === 'Topic'));
  assert.strictEqual(b.data.marks.length, 60);
  env.ctx.BOARD_MAX_ = JSON.stringify(b.data).length - 1;
  const c = boardOf(env);
  assert.strictEqual(c.data.marks.length, 20);
  assert.deepStrictEqual(c.data.marks.map(m => m.date), r.data.marks.slice(-20).map(m => m.date));
  assert.ok(c.data.notes.curriculum.length > 0);
});

test('board: Pace Settings dates come from text or date cells; each window opens the day after its finish-by date', () => {
  [paceWorld(), paceWorld({ dates: 'objects' })].forEach(env => {
    const s = boardOf(env).data.settings;
    assert.deepStrictEqual([s.start, s.laterBy, s.laterOpens, s.earlierBy, s.earlierOpens, s.decideBy], ['2031-03-03', '2031-03-30', '2031-03-31', '2031-03-23', '2031-03-24', '2031-03-31']);
  });
  const month = paceWorld({ set: Object.assign({}, BASE_SET, { 'Later window finish by': '2031-02-28', 'Earlier window booked': 'Yes' }) });
  const m = boardOf(month).data.settings;
  assert.strictEqual(m.laterOpens, '2031-03-01');
  assert.strictEqual(m.booked, true);
  const blank = paceWorld({ set: Object.assign({}, BASE_SET, { 'Later window finish by': '', 'Earlier window booked': '', 'Pace on': '' }) });
  const b = boardOf(blank).data.settings;
  assert.deepStrictEqual([b.laterBy, b.laterOpens, b.booked, b.on], [null, null, null, false]);
  assert.strictEqual(boardOf(blank).data.pace.status, '');
  assert.ok(!('w' in b) && !('cure' in b) && !('done' in b), 'weights and cure days are not sent');
});

test('board: a wrong key is refused, no trigger is made, and setup adds no rows to the pace tabs', () => {
  const env = paceWorld();
  curriculumWorld(env);
  const wrong = JSON.parse(env.ctx.doPost({ postData: { contents: JSON.stringify({ key: 'nope', action: 'board', refresh: true }) } }).text);
  assert.deepStrictEqual([wrong.ok, wrong.auth, wrong.data], [false, true, undefined]);
  assert.strictEqual(env.rows('Pace Days').length, 1, 'a refused call ran nothing');
  boardOf(env, { refresh: true });
  boardOf(env);
  assert.strictEqual(env.state.triggers.length, 0);
  const sets = env.rows('Pace Settings').length, now = env.rows('Pace Now').length;
  env.ctx.setup();
  assert.strictEqual(env.rows('Pace Settings').length, sets);
  assert.strictEqual(env.rows('Pace Now').length, now);
  assert.strictEqual(env.state.triggers.length, 0);
  const old = fresh();
  assert.strictEqual(old.post({ action: 'nothing' }).error, 'Unknown action');
});

test('board: the added code uses none of the services Apps Script lacks, and only ES5 syntax', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  const block = src.slice(src.indexOf('/* ---------- app screens: board ---------- */'), src.indexOf('/* ---------- web app ---------- */'));
  assert.ok(block.length > 4000);
  assert.deepStrictEqual(block.match(/\b(URL|TextEncoder|TextDecoder|crypto|Buffer|atob|btoa|fetch|setTimeout|setInterval|Math\.random|BigInt)\b/g), null);
  assert.deepStrictEqual(block.match(/\b(let|const|class)\s|=>|`|[A-Za-z0-9_)\]]\s*\*\*\s*[A-Za-z0-9_(]|\?\.|\?\?|\.\.\.|\b[0-9]+n\b/g), null);
  assert.deepStrictEqual(block.match(/\b(ScriptApp|UrlFetchApp|newTrigger)\b/g), null);
  assert.ok(src.indexOf('/* ---------- pace ledger ---------- */') < src.indexOf('/* ---------- app screens: board ---------- */'));
});

test('the version is 1.3.0', () => {
  assert.strictEqual(fresh().post({ action: 'ping' }).data.version, '1.3.0');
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
