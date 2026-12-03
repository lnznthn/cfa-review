# End-to-end run of the app in Chrome against test/server.js (the real sheet script on in-memory sheets).
# Start the server first: node test/server.js
import base64, json, os, re, subprocess, sys, urllib.request
from playwright.sync_api import sync_playwright
KEY = open('key.txt').read().strip()
BASE = 'http://localhost:8099/'
def dump(): return json.loads(urllib.request.urlopen(BASE + 'dump').read())
def rows(d, name): return [r for r in d[name]['rows'] if any(str(x) != '' and x is not None for x in r)]
fails = []
def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b'=').decode()
def fresh_keys():
    # A real P-256 public point (65 bytes, uncompressed) and 16 random bytes, made at test time.
    try:
        from cryptography.hazmat.primitives.asymmetric import ec
        from cryptography.hazmat.primitives import serialization as ser
        pub = ec.generate_private_key(ec.SECP256R1()).public_key().public_bytes(ser.Encoding.X962, ser.PublicFormat.UncompressedPoint)
        return b64u(pub), b64u(os.urandom(16))
    except ImportError:
        out = subprocess.check_output(['node', '-e', "const c=require('crypto');const e=c.createECDH('prime256v1');e.generateKeys();const u=b=>b.toString('base64url');console.log(u(e.getPublicKey())+' '+u(c.randomBytes(16)))"]).decode().split()
        return out[0], out[1]
def check(cond, msg):
    print(('ok  ' if cond else 'FAIL ') + msg)
    if not cond: fails.append(msg)

SW_CHECK = r"""
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(process.argv[1], 'utf8');
const shown = [], opened = [], handlers = {};
const scope = 'https://example.test/app/';
const self_ = { addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, location: { origin: 'https://example.test' } };
self_['regist' + 'ration'] = { scope, showNotification: (t, o) => { shown.push([t, o]); return Promise.resolve(); } };
let wins = [];
const clients = { claim() {}, matchAll: () => Promise.resolve(wins), openWindow: u => { opened.push(u); return Promise.resolve(); } };
const ctx = vm.createContext({ self: self_, caches: {}, clients, URL, Request: function () {}, location: self_.location, setTimeout, fetch() {} });
vm.runInContext(src, ctx);
(async () => {
  const run = async data => { let p; await handlers.push({ data, waitUntil: x => { p = x; } }); await p; };
  await run({ json: () => ({ title: 'T1', body: 'B1', tag: 'g', url: 'x' }) });
  await run(null);
  await run({ json: () => { throw new Error('bad'); } });
  assert.deepStrictEqual(shown.map(s => [s[0], s[1].body]), [['T1', 'B1'], ['CFA Review', 'Open the app.'], ['CFA Review', 'Open the app.']]);
  assert.strictEqual(shown[0][1].tag, 'g');
  const click = async url => { let p, closed = false; handlers.notificationclick({ notification: { data: { url }, close() { closed = true; } }, waitUntil: x => { p = x; } }); await p; assert(closed); };
  await click('https://elsewhere.test/evil'); await click('../outside'); await click('sub/page');
  assert.deepStrictEqual(opened, [scope, scope, scope + 'sub/page']);
  let focused = 0; wins = [{ url: scope + 'index.html', focus() { focused++; return Promise.resolve(); } }];
  await click('sub/page'); assert.strictEqual(focused, 1); assert.strictEqual(opened.length, 3);
  const answers = [], ask = (data, ports) => handlers.message({ data, ports });
  ask({ t: 'version' }, [{ postMessage: v => answers.push(v) }]);
  ask({ t: 'other' }, [{ postMessage: v => answers.push(v) }]); ask(null, [{ postMessage: v => answers.push(v) }]);
  ask({ t: 'version' }, []); ask({ t: 'version' }, undefined);
  assert.strictEqual(answers.length, 1); assert.ok(/^cfa-review-v\d+\.\d+\.\d+$/.test(answers[0]), String(answers[0]));
  console.log('sw ok');
})().catch(e => { console.error(e); process.exit(1); });
"""
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2)
    def relay(route):
        req = urllib.request.Request(BASE + 'exec', data=route.request.post_data.encode(), method='POST')
        body = urllib.request.urlopen(req).read()
        route.fulfill(status=200, body=body, headers={'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'})
    ctx.route('https://script.google.com/**', relay)
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(BASE)
    pg.click('text=Settings')
    pg.fill('#connText', 'https://script.google.com/macros/s/TEST/exec#' + KEY)
    pg.click('text=Save')
    pg.wait_for_selector('text=Synced', timeout=10000)
    pg.click('nav >> text=Today')
    check(pg.is_visible('text=quiz is ready in the Practice tool (29 questions)'), 'quiz banner shows')
    check(pg.is_visible('.big >> text=4.1.2'), 'next lesson is the Lane A pointer')
    pg.screenshot(path='shots/01-today.png', full_page=True)
    pg.click('text=Start')
    # Review of 4.1.1 (rc 1 -> Seq 8, answer is 'ABC'[8%3] = 'C'). Answer it wrong with A.
    check(pg.is_visible('text=4.1.1 · review'), 'review comes first')
    pg.click('.opt[data-l=A]'); pg.click('[data-a=xsubmit]')
    check(pg.is_visible('text=Not that one. The answer is C.'), 'wrong verdict names the answer')
    check(pg.is_visible('text=Why C is right for 4.1.1 seq 8.'), 'explanation shown on a miss')
    check(pg.is_visible('text=Not this: A error.') and pg.is_visible('text=Correct: C reason.'), 'every option explained')
    pg.screenshot(path='shots/02-review-wrong.png', full_page=True)
    pg.click('text=Next')
    # Parked 4.1.0: teach card again, then Seq 2..6
    check(pg.is_visible('text=teach card again'), 'parked pack shows teach card again')
    pg.click('text=Questions')
    for s in range(2, 7):
        ans = 'ABC'[s % 3]
        pg.click('.opt[data-l=%s]' % ans); pg.click('[data-a=xsubmit]')
        check(pg.is_visible('text=Correct.'), 're-ask seq %d correct shows verdict' % s)
        if s == 2:
            check(pg.is_visible('text=Why %s is right for 4.1.0 seq 2.' % ans), 'explanation shown on a correct answer')
            pg.screenshot(path='shots/03-correct.png', full_page=True)
        pg.click('text=Next')
    check(pg.is_visible('text=5 of 5'), 'parked re-ask scored')
    pg.click('text=Continue')
    # Lesson 4.1.2: pretest, teach, then stop at question 3
    check(pg.is_visible('text=Pretest: a guess is fine'), 'pretest note')
    pg.click('.opt[data-l=B]'); pg.click('[data-a=xsubmit]')  # seq1 answer B
    pg.click('text=Next')
    check(pg.is_visible('text=Point two, with'), 'teach card renders')
    pg.screenshot(path='shots/04-teach.png', full_page=True)
    pg.click('text=Questions')
    pg.click('.opt[data-l=C]'); pg.click('[data-a=xsubmit]')  # seq2 answer C (2%3=2 -> C) correct
    pg.click('text=Next')
    pg.click('text=Stop for now')
    check(pg.is_visible('text=Saved at question 3 of 6'), 'stop message names the question')
    pg.wait_for_selector('text=Synced', timeout=10000)
    d = dump()
    st = rows(d, 'Lesson State')
    check(st[1][1] == '4.1.2' and st[2][1] == '3', 'state saved at 4.1.2 step 3: %s %s' % (st[1][1], st[2][1]))
    pr = {r[0]: r for r in rows(d, 'Lesson Progress')}
    check(pr['4.1.1'][3] == 'Learned' and str(pr['4.1.1'][6]) == '0', 'missed review resets reviews correct')
    check(pr['4.1.0'][3] == 'Learned', 'parked pack learned after re-ask')
    check(pr['4.1.2'][3] == 'In progress' and pr['4.1.2'][4] == '3', 'in-progress row')
    check(pr['4.1.1'][9] == 'note', 'notes untouched')
    lg = rows(d, 'Lesson Log')
    check(len(lg) == 1 + 1 + 1 + 5 + 2, 'log rows appended once: %d' % len(lg))
    # Resume: teach card again, then seq 3..6 all correct; seq 5 flagged
    pg.click('text=Start')
    check(pg.is_visible('text=4.1.2 · teach card'), 'resume shows the teach card first')
    pg.click('text=Questions')
    check(pg.is_visible('text=4.1.2 · question 3 of 6'), 'resume at question 3')
    for s in range(3, 7):
        pg.click('.opt[data-l=%s]' % 'ABC'[s % 3]); pg.click('[data-a=xsubmit]')
        if s == 5:
            pg.click('text=Flag this question'); pg.fill('#flagText', 'wording is off'); pg.click('text=Flag it')
        pg.click('text=Next')
    check(pg.is_visible('text=5 of 5'), 'score counts answers from before the stop')
    check(pg.is_visible('text=Keep this: 4.1.2') or pg.is_visible('th >> text=Group'), 'cheat sheet after score')
    pg.screenshot(path='shots/05-close.png', full_page=True)
    pg.click('text=Continue')
    check(pg.is_visible('text=Lesson saved. What next?'), 'what-next card')
    check(pg.is_visible('text=Another lesson') and pg.is_visible('text=Switch lane') and pg.is_visible('text=Done for today'), 'options listed')
    pg.screenshot(path='shots/06-next.png', full_page=True)
    pg.click('text=Another lesson')
    # 4.2.1 has no per-option notes: explanation still shows
    pg.click('.opt[data-l=A]'); pg.click('[data-a=xsubmit]')
    check(pg.is_visible('text=Why B is right for 4.2.1 seq 1.'), 'Why shows even without per-option notes')
    pg.click('text=Stop for now')
    pg.wait_for_selector('text=Synced', timeout=10000)
    d = dump()
    pr = {r[0]: r for r in rows(d, 'Lesson Progress')}
    check(pr['4.1.2'][3] == 'Learned', '4.1.2 learned')
    check('FIX: Seq 5: wording is off' in str(pr['4.1.2'][9]), 'flag reached the notes')
    qz = rows(d, 'Lesson Quizzes')
    check(qz[1][4] == 'Ready' and qz[2][4] == 'Not started', 'module statuses: %s %s' % (qz[1][4], qz[2][4]))
    st = rows(d, 'Lesson State')
    check(st[1][1] == '4.2.1' and st[2][1] == '2', 'pointer at 4.2.1 step 2: %s %s' % (st[1][1], st[2][1]))
    # Offline: answer while the sheet is unreachable, then come back
    ctx.unroute('https://script.google.com/**')
    ctx.route('https://script.google.com/**', lambda r: r.abort())
    ctx.set_offline(True)
    pg.click('text=Start')
    pg.click('text=Questions')
    pg.click('.opt[data-l=C]'); pg.click('[data-a=xsubmit]')
    check(pg.is_visible('text=Why C is right for 4.2.1 seq 2.'), 'works offline')
    pg.click('text=Stop for now')
    pg.click('nav >> text=Progress')
    pg.click('text=4.1 · Module 1: Sample')
    pg.fill('#qCorrect', '23'); pg.click('text=Save score')
    check(pg.is_visible('text=Cleared · 79%'), 'quiz score saved offline')
    pg.screenshot(path='shots/07-progress.png', full_page=True)
    ctx.unroute('https://script.google.com/**')
    ctx.route('https://script.google.com/**', relay)
    ctx.set_offline(False)
    pg.evaluate("window.dispatchEvent(new Event('online'))")
    pg.wait_for_timeout(2500)
    print('label after online:', pg.inner_text('.sync'))
    pg.wait_for_selector('text=Synced', timeout=10000)
    d = dump()
    qz = rows(d, 'Lesson Quizzes')
    check(qz[1][4] == 'Cleared' and qz[1][5] == 79, 'offline quiz score reached the sheet')
    check(any(r[1] == '4.2.1' and r[5] == 'Seq 2' for r in rows(d, 'Lesson Log')), 'offline answer reached the log')
    pg.click('nav >> text=Cheat sheets')
    pg.fill('#cheatQ', 'two')
    check(pg.is_visible('text=Fact two') and not pg.is_visible('text=Item 4.1.1'), 'cheat sheet search')
    pg.screenshot(path='shots/08-cheat.png', full_page=True)
    # Desktop + dark
    pg2 = b.new_context(viewport={'width': 1280, 'height': 900}, color_scheme='dark').new_page()
    pg2.goto(BASE + '?demo')
    pg2.click('text=Start'); pg2.click('[data-a=pick][data-l=A]'); pg2.click('[data-a=xnext]')
    check(pg2.is_visible('.x-shell') and pg2.is_visible('.x-verdict'), 'computer session uses the exam-style screen')
    pg2.screenshot(path='shots/09-demo-dark.png', full_page=True)

    # ---------- notifications ----------
    P256DH, AUTH = fresh_keys()
    APP_VER = re.search(r"var VERSION = '([0-9.]+)'", open('../index.html').read()).group(1)
    check(("const CACHE = 'cfa-review-v" + APP_VER + "'") in open('../sw.js').read(), 'sw.js cache name is cfa-review-v + the app VERSION')
    SUB_JS = """
      (function () {
        var perm = 'default', sub = null, shape = %(shape)s;
        window.__upd = 0;
        function Fake() {}
        Fake.requestPermission = function () { perm = 'granted'; return Promise.resolve('granted'); };
        Object.defineProperty(Fake, 'permission', { get: function () { return perm; } });
        window.Notification = Fake;
        var pm = {
          getSubscription: function () { return Promise.resolve(sub); },
          subscribe: function () {
            if (shape.reject) { var e = new Error('Push subscription failed - push service error'); e.name = 'AbortError'; return Promise.reject(e); }
            sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/PLACEHOLDER-PATH-ONLY', toJSON: function () { return { endpoint: this.endpoint, keys: { p256dh: shape.p256dh, auth: shape.auth } }; }, unsubscribe: function () { sub = null; return Promise.resolve(true); } };
            return Promise.resolve(sub);
          }
        };
        // The active worker answers a version question the way sw.js does; swMode 'old' answers with an old name, 'silent' never answers.
        var fake = {
          pushManager: pm,
          update: function () { window.__upd++; return Promise.resolve(); },
          active: { postMessage: function (m, ports) {
            if (shape.swMode === 'silent' || !m || m.t !== 'version' || !ports || !ports[0]) return;
            ports[0].postMessage(shape.swMode === 'old' ? 'cfa-review-v0.0.1' : 'cfa-review-v' + shape.ver);
          } }
        };
        Object.defineProperty(navigator.serviceWorker, 'ready', { get: function () { return Promise.resolve(fake); } });
        if (shape.brave) navigator.brave = { isBrave: function () { return Promise.resolve(true); } };
        localStorage.setItem('cfa.conn', JSON.stringify({ url: 'https://script.google.com/macros/s/TEST/exec', key: shape.key }));
      })();
    """
    def relay_push(route):
        # The page's own origin is localhost, which the back end will not keep as the site address; present a placeholder one.
        data = json.loads(route.request.post_data)
        if data.get('action') == 'subscribe': data['origin'] = 'https://app.example.test'
        req = urllib.request.Request(BASE + 'exec', data=json.dumps(data).encode(), method='POST')
        route.fulfill(status=200, body=urllib.request.urlopen(req).read(), headers={'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*'})
    def push_page(**kw):
        shape = dict(p256dh=P256DH, auth=AUTH, key=KEY, reject=False, brave=False, swMode='ok', ver=APP_VER); shape.update(kw)
        c = b.new_context(viewport={'width': 390, 'height': 844})
        c.route('https://script.google.com/**', relay_push)
        c.add_init_script(SUB_JS % {'shape': json.dumps(shape)})
        q = c.new_page(); perrs = []
        q.on('pageerror', lambda e: perrs.append(str(e)))
        q.goto(BASE); q.click('nav >> text=Settings')
        return c, q, perrs
    c1, q, perrs = push_page()
    check(q.is_visible('h2:text("Notifications")'), 'Notifications block renders in settings')
    q.wait_for_selector('text=Notifications on this device:', timeout=8000)
    check(q.is_visible('text=Off') and q.is_visible('[data-a=pushon]'), 'device starts Off with a Turn on button')
    before = len(rows(dump(), 'Notification Devices')) if 'Notification Devices' in dump() else 0
    q.click('[data-a=pushon]')
    q.wait_for_selector('[data-a=pushoff]', timeout=8000)
    check(q.is_visible('b:text("On")'), 'Turn on leads to state On')
    nd = rows(dump(), 'Notification Devices')
    check(len(nd) > before, 'new row in the Notification Devices tab (%d rows, was %d)' % (len(nd), before))
    q.click('[data-a=pushtest]')
    q.wait_for_selector('text=fcm.googleapis.com', timeout=8000)
    body = q.inner_text('body')
    print('test notification lines:', [l for l in body.split('\n') if 'fcm.googleapis.com' in l])
    check('Browser' in body and 'fcm.googleapis.com' in body, 'test result shows device label and host')
    check('accepted by the push service' in body, 'test result says the push service accepted the message')
    check('PLACEHOLDER-PATH-ONLY' not in body and 'fcm/send' not in body, 'page text never contains the endpoint path')
    check(not perrs, 'no page errors on notifications flow: %s' % perrs)
    check(q.evaluate('window.__upd') >= 1, 'the page asked the worker to update when Settings opened')
    c1.close()
    # a stale or silent worker: the "still updating" text shows and no device row is added
    for mode in ('old', 'silent'):
        cs, qs, perrs_s = push_page(swMode=mode)
        qs.wait_for_selector('[data-a=pushon]', timeout=8000)
        n0 = len(rows(dump(), 'Notification Devices'))
        qs.click('[data-a=pushon]')
        qs.wait_for_selector('text=The app is still updating. Close it completely, open it again with signal, then tap Turn on.', timeout=10000)
        check(len(rows(dump(), 'Notification Devices')) == n0, 'worker answering %s: no device row added' % mode)
        check(qs.is_visible('[data-a=pushon]') and not qs.is_visible('[data-a=pushoff]'), 'worker answering %s: the switch stays Off' % mode)
        check(qs.evaluate('window.__upd') >= 2, 'worker answering %s: the page asked it to update' % mode)
        check(not perrs_s, 'no page errors with a %s worker: %s' % (mode, perrs_s))
        cs.close()
    c2 = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')
    q2 = c2.new_page(); q2.goto(BASE); q2.click('nav >> text=Settings')
    check(q2.is_visible('text=add CFA Review to the Home Screen') and not q2.is_visible('[data-a=pushon]'), 'iPhone outside the Home Screen shows the hint and no Turn on')
    c2.close()
    c3, q3, perrs3 = push_page(reject=True, brave=True)
    q3.wait_for_selector('[data-a=pushon]', timeout=8000)
    q3.click('[data-a=pushon]')
    q3.wait_for_selector('text=Use Google services for push messaging', timeout=8000)
    check(q3.is_visible('text=In Brave, open Settings'), 'Brave hint shows when subscribe is rejected')
    c3.close()
    # service worker: stub globals, fake push and click events
    r = subprocess.run(['node', '-e', SW_CHECK, os.path.join('..', 'sw.js')], capture_output=True, text=True)
    print(r.stdout.strip(), r.stderr.strip())
    check(r.returncode == 0 and 'sw ok' in r.stdout, 'service worker push and click handlers behave')
    check(not errs, 'no page errors: %s' % errs)
    b.close()
print('%d failed' % len(fails))
sys.exit(1 if fails else 0)
