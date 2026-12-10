# End-to-end run of the app in Chrome against test/server.js (the real sheet script on in-memory sheets).
# Start the server first: node test/server.js
import base64, json, math, os, re, subprocess, sys, urllib.request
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
def now_of(d):
    # Pace Now as {label: value}
    return {r[0]: r[1] for r in rows(d, 'Pace Now')[1:]}
def rnd(x): return int(math.floor(float(x) + 0.5))
def gap_text(gap, line, owed):
    g = rnd(gap)
    if g >= 1: return '%d behind the %s line before today\'s %d.' % (g, line, owed) if owed > 0 else '%d behind the %s line.' % (g, line)
    return '%d ahead of the %s line.' % (-g, line) if g <= -1 else 'On the %s line.' % line
def last_badge(page):
    v = page.evaluate('window.__badge')
    return v[-1] if v else None
def check(cond, msg):
    print(('ok  ' if cond else 'FAIL ') + msg)
    if not cond: fails.append(msg)

SW_CHECK = r"""
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(process.argv[1], 'utf8');
const shown = [], opened = [], handlers = {};
const scope = 'https://example.test/app/';
const calls = []; let badgeMode = 'ok';
const nav = {
  setAppBadge: n => { calls.push(['set', n]); if (badgeMode === 'throw') throw new Error('no badge'); return badgeMode === 'reject' ? Promise.reject(new Error('no badge')) : Promise.resolve(); },
  clearAppBadge: () => { calls.push(['clear']); if (badgeMode === 'throw') throw new Error('no badge'); return badgeMode === 'reject' ? Promise.reject(new Error('no badge')) : Promise.resolve(); }
};
const self_ = { addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {}, location: { origin: 'https://example.test' }, navigator: nav };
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
  let focused = 0; const posted = [];
  wins = [{ url: scope + 'index.html', postMessage: m => posted.push(m), focus() { focused++; return Promise.resolve(); } }];
  await click('sub/page'); assert.strictEqual(focused, 1); assert.strictEqual(opened.length, 3);
  // a click with a window open tells it what to open, focuses it and never opens another
  const J = JSON.stringify; assert.strictEqual(J(posted), J([{ t: 'open', open: '' }]));
  await click('./?open=start'); assert.strictEqual(J(posted[1]), J({ t: 'open', open: 'start' }));
  await click('./?open=reviews'); assert.strictEqual(J(posted[2]), J({ t: 'open', open: 'reviews' }));
  await click('./?open=other'); assert.strictEqual(J(posted[3]), J({ t: 'open', open: '' }));
  await click('https://elsewhere.test/?open=start'); assert.strictEqual(J(posted[4]), J({ t: 'open', open: '' }));
  assert.strictEqual(posted.length, 5); assert.strictEqual(focused, 5); assert.strictEqual(opened.length, 3);
  // no window: the address opens with the open parameter
  wins = []; await click('./?open=start'); assert.strictEqual(opened[3], scope + '?open=start');
  await click('./?open=reviews'); assert.strictEqual(opened[4], scope + '?open=reviews');
  // push: the icon number, and options for a tagged reminder
  shown.length = 0; calls.length = 0;
  await run({ json: () => ({ title: 'R', body: 'b', tag: 'cfa-remind', url: './?open=start', day: '2031-01-02', slot: 2, badge: 3 }) });
  assert.deepStrictEqual(calls, [['set', 3]]); assert.strictEqual(shown.length, 1);
  assert.strictEqual(shown[0][1].renotify, true); assert.strictEqual(shown[0][1].tag, 'cfa-remind');
  assert.strictEqual(J(shown[0][1].data), J({ url: './?open=start', day: '2031-01-02', slot: 2 }));
  calls.length = 0; await run({ json: () => ({ title: 'R', tag: 'cfa-remind', badge: 0 }) }); assert.deepStrictEqual(calls, [['clear']]);
  for (const bad of [undefined, -1, 'x', 1e6, 2.5, null, '3']) {
    calls.length = 0; shown.length = 0;
    await run({ json: () => ({ title: 'R', tag: 'cfa-remind', badge: bad }) });
    assert.strictEqual(calls.length, 0, 'badge ' + String(bad)); assert.strictEqual(shown.length, 1);
  }
  for (const mode of ['throw', 'reject']) {
    badgeMode = mode; calls.length = 0; shown.length = 0;
    await run({ json: () => ({ title: 'R', badge: 4 }) }); await run({ json: () => ({ title: 'R', badge: 0 }) });
    assert.strictEqual(calls.length, 2); assert.strictEqual(shown.length, 2);
  }
  badgeMode = 'ok';
  shown.length = 0; await run({ json: () => ({ title: 'T', body: 'B', url: './' }) });
  assert.strictEqual('renotify' in shown[0][1], false); assert.strictEqual(J(shown[0][1].data), J({ url: './' }));
  calls.length = 0; delete nav.clearAppBadge; await run({ json: () => ({ title: 'R', badge: 0 }) }); assert.deepStrictEqual(calls, [['set', 0]]);
  delete nav.setAppBadge; await run({ json: () => ({ title: 'R', badge: 2 }) });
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
    # The sheet's zone is UTC+8; the device takes the same zone so both sides agree on the day.
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, timezone_id='Asia/Singapore')
    # Icon badge stubs: every call is recorded in window.__badge (a number, or 0 for a clear).
    BADGE_JS = """
      window.__badge = [];
      navigator.setAppBadge = function (n) { window.__badge.push(n); return Promise.resolve(); };
      navigator.clearAppBadge = function () { window.__badge.push(0); return Promise.resolve(); };
    """
    ctx.add_init_script(BADGE_JS)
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
    # ---------- pace: the first sync fetched the board ----------
    pg.wait_for_selector('section.pace .big', timeout=8000)
    pn = now_of(dump()); owed0 = rnd(pn['Owed today']); behind0 = float(pn['Behind later line'])
    shown = int(re.match(r'\d+', pg.inner_text('section.pace .big')).group(0))
    check(pn['Status'] == 'ok' and owed0 > 0, 'the sheet ledger ran on the first sync with a number owed (%s, %s)' % (pn['Status'], owed0))
    check(shown == owed0, 'today card number %d equals Pace Now Owed today %d' % (shown, owed0))
    check(last_badge(pg) == owed0, 'icon badge set to the same number: %s' % pg.evaluate('window.__badge'))
    check(pg.inner_text('nav .tabn') == str(owed0), 'Today tab pill shows the number')
    check(pg.is_visible('text=' + gap_text(behind0 - owed0, 'minimum', owed0)), 'gap line on Today: ' + gap_text(behind0 - owed0, 'minimum', owed0))
    check(pg.is_visible('text=Arrears:') and pg.is_visible('text=Streak'), 'arrears and streak show on Today')
    head = pg.inner_text('section.pace .big').replace('\n', ' ')
    check(head == '%d owed today' % owed0, 'Today headline states what is owed: %r' % head)
    check(re.search(r'^\d+ of \d+ done$', pg.inner_text('section.pace').replace('\n\n', '\n'), re.M) is not None and 'still owed today against' not in pg.inner_text('section.pace'), 'Today shows the progress line "<done> of <min> done" and not the old sentence')
    gapin = pg.evaluate("""() => { var ps = Array.from(document.querySelectorAll('section.pace p')), g = ps.filter(function (p) { return /minimum line/.test(p.textContent); })[0], sk = ps.filter(function (p) { return /^Streak/.test(p.textContent); })[0];
      var blk = sk && sk.closest('.pdiv'), big = document.querySelector('section.pace .big');
      return { found: !!g, inStreak: !!(g && blk && blk.contains(g)), streakHasGap: !!(blk && /minimum line|behind/.test(blk.textContent)), after: !!(g && (big.compareDocumentPosition(g) & 4)), before: !!(g && blk && (g.compareDocumentPosition(blk) & 4)) }; }""")
    check(gapin['found'] and not gapin['inStreak'] and not gapin['streakHasGap'] and gapin['after'] and gapin['before'], 'pace-gap line sits under the headline, outside the streak block: %s' % gapin)
    pg.click('nav >> text=Progress')
    g1 = rnd(behind0 - owed0)
    want = 'Later window: ' + ('%d pack%s behind the minimum line.' % (g1, '' if g1 == 1 else 's') if g1 >= 1 else '%d pack%s ahead of the minimum line.' % (-g1, '' if g1 == -1 else 's') if g1 <= -1 else 'on the minimum line.')
    check(pg.is_visible('text=' + want), 'Progress gap row: ' + want)
    check(pg.is_visible("text=Not counting today's %d still to do." % owed0), "Progress row says today's %d still to do" % owed0)
    check(pg.is_visible('svg.tl'), 'timeline svg renders')
    check(pg.locator('svg.tl .win').count() == 2, 'both window markers drawn')
    check(pg.locator('svg.tl [data-a=tlmark]').count() >= 1, 'at least one mark under the axis (%d)' % pg.locator('svg.tl [data-a=tlmark]').count())
    tl_text = ' | '.join(pg.locator('svg.tl text').all_text_contents())
    check('Earlier window' in tl_text and 'Later window' in tl_text and 'Expected' in tl_text, 'timeline labels present: ' + tl_text)
    ticks = [x for x in pg.locator('svg.tl text').all_text_contents() if re.fullmatch(r'(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)( \d+)?', x)]
    check(ticks and all(re.fullmatch(r'[A-Z][a-z]{2}', x) for x in ticks), 'month ticks are names only: %s' % ticks)
    pg.locator('svg.tl [data-a=tlmark]').first.click(force=True)
    check('select a mark' not in pg.inner_text('.tldet').lower(), 'tapping a mark shows its detail')
    pg.screenshot(path='shots/pace-progress.png', full_page=True)
    check(pg.locator('[data-a=ctopic]').count() == 10, 'ten topics listed')
    pg.click('[data-a=ctopic] >> nth=0')
    check(pg.locator('.mrow').count() == 2 and pg.is_visible('text=Module A1') and pg.is_visible('text=Module A2'), 'expanding Topic A lists its modules')
    pg.click('[data-a=ctopic] >> nth=0')
    check(pg.locator('.mrow').count() == 0, 'collapsing hides them')
    # the device keeps the last figures: reload with the sheet unreachable
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', lambda r: r.abort())
    pg.reload(); pg.wait_for_selector('nav')
    pg.click('nav >> text=Today')
    check(pg.is_visible('section.pace .big') and int(re.match(r'\d+', pg.inner_text('section.pace .big')).group(0)) == owed0, 'Today card renders from the device copy with the sheet unreachable')
    check(pg.is_visible('text=(sheet time)'), 'age line shows')
    pg.click('nav >> text=Progress')
    check(pg.is_visible('svg.tl') and pg.locator('[data-a=ctopic]').count() == 10 and pg.is_visible('text=Later window:'), 'Progress renders from the device copy')
    # a day later than the figures: the number goes, the badge clears, the screen says why
    pg.evaluate("S.board.data.pace.today = addDays(today(), -1); render();")
    check(last_badge(pg) == 0, 'stale figures clear the icon badge')
    pg.click('nav >> text=Today')
    check(pg.is_visible('text=These figures are from') and pg.locator('section.pace .big').count() == 0 and pg.locator('nav .tabn').count() == 0, 'stale day says so and shows no number')
    pg.click('nav >> text=Progress')
    check(pg.is_visible('text=These figures are from') and pg.is_visible('text=Later window:') and pg.is_visible('svg.tl'), 'stale day still shows the Progress rows and timeline with its date line')
    pg.click('nav >> text=Today')
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', relay)
    pg.reload(); pg.wait_for_selector('text=Synced', timeout=10000); pg.wait_for_selector('section.pace .big', timeout=8000)
    check(last_badge(pg) == owed0, 'fresh figures bring the badge back')
    # Timeline at phone widths: window labels apart and inside the chart, tap zones at least 24 by 24, one per cluster, never overlapping, at most two mark rows
    TLBOX = """() => { var svg = document.querySelector('svg.tl'), sb = svg.getBoundingClientRect(), R = function (e) { var r = e.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; };
      var labs = Array.from(svg.querySelectorAll('text')).filter(function (t) { return /^(Earlier|Later) window/.test(t.textContent); }).map(R);
      return { svg: [sb.left, sb.top, sb.right, sb.bottom], labs: labs, hits: Array.from(svg.querySelectorAll('rect.hit')).map(R), ys: Array.from(svg.querySelectorAll('.mkg')).map(function (g) { var r = g.getBoundingClientRect(); return (r.top + r.bottom) / 2; }) }; }"""
    # The demo board's mark dates move with the day the server starts, so these checks set their own marks, relative to the board's today: four on consecutive days (a cluster) and one far off (a lone mark)
    pg.evaluate("window.__marks1 = S.board.data.marks; S.board.data.marks = [3, 4, 5, 6, 45].map(function (n) { return { date: addDays(today(), n), kind: 'weekly', line: 'min' }; }); S.tlSel = null; render();")
    inter = lambda a, b: a[0] < b[2] - 0.01 and b[0] < a[2] - 0.01 and a[1] < b[3] - 0.01 and b[1] < a[3] - 0.01
    for w in (320, 375, 390, 1280):
        pg.set_viewport_size({'width': w, 'height': 844}); pg.click('nav >> text=Today'); pg.click('nav >> text=Progress'); pg.wait_for_selector('svg.tl')
        bx = pg.evaluate(TLBOX)
        inside = all(l[0] >= bx['svg'][0] - 0.01 and l[2] <= bx['svg'][2] + 0.01 and l[1] >= bx['svg'][1] - 0.01 and l[3] <= bx['svg'][3] + 0.01 for l in bx['labs'])
        check(len(bx['labs']) == 2 and not inter(bx['labs'][0], bx['labs'][1]) and inside, 'timeline at %d px: the two window labels do not touch and lie inside the chart: %s' % (w, bx['labs']))
        check(len(bx['hits']) >= 1 and all(h[2] - h[0] >= 24 and h[3] - h[1] >= 24 for h in bx['hits']), 'timeline at %d px: every mark hit box is at least 24 by 24 (smallest %s)' % (w, [round(min(h[2] - h[0] for h in bx['hits']), 1), round(min(h[3] - h[1] for h in bx['hits']), 1)]))
        check(not any(inter(a, b) for i, a in enumerate(bx['hits']) for b in bx['hits'][i + 1:]), 'timeline at %d px: no two cluster hit boxes overlap' % w)
        ys = sorted(bx['ys']); rowsn = 1 + sum(1 for a, b in zip(ys, ys[1:]) if b - a > 6)
        check(len(ys) >= 1 and rowsn <= 2, 'timeline at %d px: the marks strip is at most two rows (%d)' % (w, rowsn))
    # Tapping a cluster lists every mark in it, in date order; a lone mark lists one
    MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    key = lambda t: (MON.index(t.split()[1]), int(t.split()[0]))
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.click('nav >> text=Today'); pg.click('nav >> text=Progress'); pg.wait_for_selector('svg.tl')
    labs = pg.locator('svg.tl [data-a=tlmark]').evaluate_all('els => els.map(e => e.getAttribute("aria-label"))')
    multi = [i for i, l in enumerate(labs) if re.match(r'^\d+ marks, ', l)]
    check(len(multi) >= 1, 'a cluster of marks exists on the set marks: %s' % labs)
    check(len(multi) >= 1 and all(re.match(r'^\d+ marks, \d+( to \d+)? [A-Z][a-z]{2}$|^\d+ marks, \d+ [A-Z][a-z]{2} to \d+ [A-Z][a-z]{2}$', labs[i]) for i in multi), 'a cluster names its count and dates: %s' % labs)
    cnt = int(labs[multi[0]].split()[0]) if multi else 0
    if multi: pg.locator('svg.tl [data-a=tlmark]').nth(multi[0]).click(force=True)
    lines = pg.locator('.tldet p').all_text_contents()
    check(multi and len(lines) == cnt and cnt >= 2 and [key(l) for l in lines] == sorted(key(l) for l in lines), 'a cluster of %d marks shows %d detail lines in date order: %s' % (cnt, len(lines), lines))
    pg.screenshot(path='shots/timeline-cluster-open.png')
    pg.set_viewport_size({'width': 1280, 'height': 900}); pg.click('nav >> text=Today'); pg.click('nav >> text=Progress'); pg.wait_for_selector('svg.tl')
    labs = pg.locator('svg.tl [data-a=tlmark]').evaluate_all('els => els.map(e => e.getAttribute("aria-label"))')
    lone = [i for i, l in enumerate(labs) if not re.match(r'^\d+ marks, ', l)]
    check(len(lone) >= 1, 'at 1280 px there is a lone mark: %s' % labs)
    pg.evaluate('S.tlSel = null; render();')
    if lone: pg.locator('svg.tl [data-a=tlmark]').nth(lone[0]).click(force=True)
    check(lone and pg.locator('.tldet p').count() == 1 and 'Select a mark' not in pg.inner_text('.tldet'), 'a lone mark shows exactly one detail line: %s' % pg.locator('.tldet p').all_text_contents())
    pg.evaluate("S.board.data.marks = window.__marks1; S.tlSel = null; render();")
    # Lone marks (far apart) keep a 24 by 24 hit box at every width, including 740 to 899 px where the page column is narrower than on a desktop
    pg.evaluate("window.__marks0 = S.board.data.marks; S.board.data.marks = [{ date: addDays(today(), 3), kind: 'weekly', line: 'min' }, { date: addDays(today(), 45), kind: 'weekly', line: 'min' }]; S.tlSel = null;")
    lonesz = {}
    for w in (760, 800, 820, 880, 900):
        pg.set_viewport_size({'width': w, 'height': 900}); pg.click('nav >> text=Today'); pg.click('nav >> text=Progress'); pg.wait_for_selector('svg.tl')
        lonesz[w] = pg.evaluate("Array.from(document.querySelectorAll('svg.tl rect.hit')).map(function (r) { var b = r.getBoundingClientRect(); return [Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10]; })")
    check(all(len(v) == 2 and all(x[0] >= 24 and x[1] >= 24 for x in v) for v in lonesz.values()), 'two lone marks keep a hit box of at least 24 by 24 at 760, 800, 820, 880 and 900 px: %s' % lonesz)
    pg.evaluate("S.board.data.marks = window.__marks0; S.tlSel = null; render();")
    pg.set_viewport_size({'width': 390, 'height': 844}); pg.click('nav >> text=Today')
    # paceView on its own
    UNIT = """() => {
      var t = '2031-03-11', P = function (o) { return Object.assign({ status: 'ok', today: t, minToday: 3, owedToday: 3, targetToday: null, behindLater: 5, pile: [] }, o); };
      var B = function (p, ds) { return { data: { pace: p, doneStatuses: ds || ['learned', 'mastered'], notes: {} }, fetchedAt: Date.now() }; };
      var L = function (n, st) { var o = {}; for (var i = 0; i < n; i++) o['x' + i] = { learnedOn: t, status: st || 'Learned' }; return { progress: o, quizzes: [] }; };
      var a = paceView(B(P({ sessionsToday: 0 })), L(0), [], t);
      var b = paceView(B(P({ sessionsToday: 3, minToday: 3, owedToday: 0, behindLater: 1 })), L(5), [], t);
      var c = paceView(B(P({ sessionsToday: null, minToday: 5, owedToday: 2 })), L(0), [], t);
      var c2 = paceView(B(P({ sessionsToday: null, minToday: 5, owedToday: 2 })), L(4), [], t);
      var pile = [{ opened: '2031-03-05', due: '2031-03-08', n: 2 }, { opened: '2031-03-02', due: '2031-03-06', n: 1 }];
      var d1 = paceView(B(P({ sessionsToday: 0, minToday: 2, owedToday: 2, pile: pile, pileTotal: 3 })), L(3), [], t);
      var d2 = paceView(B(P({ sessionsToday: 0, minToday: 2, owedToday: 2, pile: pile, pileTotal: 3 })), L(5), [], t);
      var e = paceView(B(P({ sessionsToday: 0 }), ['mastered']), L(2, 'Learned'), [], t);
      return { a: [a.gapLater, a.owed, fmtN(a.gapLater)], b: [b.gapLater, fmtN(b.gapLater), b.owed], c: [c.sToday, c.owed], c2: [c2.eff, c2.extra, c2.owed], d1: d1.pile.map(function (x) { return [x.opened, x.n]; }), d2: d2.pile.length, e: e.local, ok: a.state };
    }"""
    u = pg.evaluate(UNIT)
    check(u['a'] == [2, 3, '2 behind'] and u['ok'] == 'ok', 'paceView: behind 5 with owed 3 gives gap 2: %s' % u['a'])
    check(u['b'][1] == '1 ahead' and u['b'][0] == -1 and u['b'][2] == 0, 'paceView: sessions above the minimum read ahead: %s' % u['b'])
    check(u['c'] == [3, 2] and u['c2'] == [4, 1, 1], 'paceView: null sessionsToday falls back to minimum minus owed: %s %s' % (u['c'], u['c2']))
    check(u['d1'] == [['2031-03-05', 2]] and u['d2'] == 0, 'paceView: pile is paid oldest first: %s %s' % (u['d1'], u['d2']))
    check(u['e'] == 0, 'paceView: only the sheet\'s done statuses count on this device')
    UNIT3 = """() => {
      var t = '2031-03-11', P = function (o) { return Object.assign({ status: 'ok', today: t, minToday: 3, owedToday: 3, targetToday: null, behindLater: 5, pile: [], streak: 4, streakAtRisk: false }, o); };
      var B = function (p) { return { data: { pace: p, doneStatuses: ['learned', 'mastered'], notes: {} }, fetchedAt: Date.now() }; };
      var L = function (n) { var o = {}; for (var i = 0; i < n; i++) o['x' + i] = { learnedOn: t, status: 'Learned' }; return { progress: o, quizzes: [] }; };
      var show = function (p, n) { var d = document.createElement('div'); d.innerHTML = viewPaceToday(paceView(B(p), L(n), [], t)); return [d.querySelector('.big').textContent, d.querySelector('.big + p').textContent, d.textContent.indexOf('still owed today against') < 0]; };
      return { owed: show(P({ sessionsToday: 1, owedToday: 2 }), 0), met: show(P({ sessionsToday: 3, owedToday: 0 }), 0), none: show(P({ minToday: 0, owedToday: 0, sessionsToday: 0 }), 0) };
    }"""
    u3 = pg.evaluate(UNIT3)
    check(u3['owed'] == ['2 owed today', '1 of 3 done', True], 'headline with something owed: %s' % u3['owed'])
    check(u3['met'] == ['Minimum met', '3 of 3 done', True], 'headline with nothing owed: %s' % u3['met'])
    check(u3['none'][0] == 'Minimum met' and u3['none'][1] == 'No minimum today.', 'headline with no minimum: %s' % u3['none'])
    UNIT2 = """() => {
      var t = '2031-03-11', out = {};
      var P = function (o) { return Object.assign({ status: 'ok', today: t, minToday: 3, owedToday: 3, targetToday: 4, targetOn: true, behindLater: 7, behindEarlier: 9, pile: [], sessionsToday: 0, streak: 4, streakAtRisk: false }, o); };
      var mk = function (date, kind, line, extra) { return Object.assign({ date: date, kind: kind, line: line, p: 50, pi: 50, finish: '2031-05-01', before: 3, after: 3, rateBefore: 1, rateAfter: 1, snapped: '', note: '' }, extra || {}); };
      var marks = [mk('2031-03-03', 'start', 'both', { before: '', after: 3 }), mk('2031-03-08', 'weekly', 'min'), mk('2031-03-08', 'weekly', 'target'), mk('2031-03-09', 'snap', 'both', { snapped: 1, before: 3, after: 4 }), mk('2031-03-10', 'quiz', '-'), mk('2031-03-10', 'dates', 'both'), mk('2031-03-10', 'weekly', 'min'), mk('2031-03-11', 'quiz', '-')];
      var data = function (p, ms) { return { pace: p, doneStatuses: ['learned', 'mastered'], notes: {}, marks: ms || marks,
        settings: { on: true, start: '2031-03-03', laterBy: '2031-05-01', laterOpens: '2031-05-02', earlierBy: '2031-04-15', earlierOpens: '2031-04-16', decideBy: '2031-03-31', booked: false },
        curriculum: { rows: [], totals: { packsExpected: 100, packsDone: 40, packsLeft: 60, estShare: 0 } } }; };
      var B = function (p, ms) { return { data: data(p, ms), fetchedAt: Date.now() }; };
      var none = { progress: {}, quizzes: [] };
      var L = function (n) { var o = {}; for (var i = 0; i < n; i++) o['x' + i] = { learnedOn: t, status: 'Learned' }; return { progress: o, quizzes: [] }; };
      var box = document.createElement('div');
      var draw = function (board, view, narrow) { var ser = seriesOf(none.progress, board.data.doneStatuses, 40, view.extra); box.innerHTML = timelineSvg(board, view, ser, narrow); return { ser: ser, svg: box.firstChild }; };
      // 1: the polylines pass through the packs done now plus the gap shown in the rows
      var b1 = B(P({})), v1 = paceView(b1, none, [], t), r1 = draw(b1, v1, true);
      var yOf = function (v) { var yMax = 1.05 * 100; return Math.round((160 - v / yMax * (160 - 52)) * 10) / 10; };
      var mid = function (cls) { var pl = r1.svg.querySelector('polyline.' + cls); return pl ? pl.getAttribute('points').split(' ').map(function (q) { return q.split(',').map(Number); }) : null; };
      var tx = Number(r1.svg.querySelector('line.today').getAttribute('x1'));
      var lm = mid('lmin'), lt = mid('ltgt');
      out.g1 = [v1.gapLater, v1.gapEarlier];
      out.min = lm && lm.length === 3 ? [lm[1][0] === tx, lm[1][1], yOf(r1.ser.end + v1.gapLater), yOf(40 + 7)] : lm;
      out.tgt = lt && lt.length === 3 ? [lt[1][0] === tx, lt[1][1], yOf(r1.ser.end + v1.gapEarlier)] : lt;
      out.end = lm ? [lm[2][1], yOf(100)] : null;
      // 2: marks keep their own x, same-day marks merge, rows stack, hit zones are 24 wide
      var gs = Array.prototype.slice.call(r1.svg.querySelectorAll('.mkg'));
      var hs = Array.prototype.slice.call(r1.svg.querySelectorAll('rect.hit'));
      out.nm = gs.length;
      out.xs = gs.map(function (g) { return Number(g.getAttribute('data-x')); });
      out.tx = tx; out.w = hs.map(function (r) { return Number(r.getAttribute('width')); });
      out.h = hs.map(function (r) { return Number(r.getAttribute('height')); });
      out.titles = gs.map(function (g) { return g.querySelector('title').textContent; });
      out.vb = r1.svg.getAttribute('viewBox');
      out.late = gs.length ? Math.max.apply(null, out.xs) <= tx + 0.06 : null;
      // 3: a blank cell is not a zero
      out.l3 = [markLine(marks[0], b1.data.settings), markLine(mk('2031-03-03', 'snap', 'both', { snapped: '', before: '', after: '' }), null), markLine(mk('2031-03-03', 'start', 'min', { before: 2, after: 5 }), null)];
      // 4: no sessions count, owed 0: the day's count is the minimum, or what this device logged
      var f1 = paceView(B(P({ sessionsToday: null, owedToday: 0, minToday: 3 })), none, [], t), f2 = paceView(B(P({ sessionsToday: null, owedToday: 0, minToday: 3 })), L(5), [], t), f3 = paceView(B(P({ sessionsToday: null, owedToday: 1, minToday: 3 })), none, [], t);
      out.f = [f1.sToday, f1.owed, f2.sToday, f2.extra, f3.sToday, f3.owed];
      // 9: nothing left on the plan: no gap rows
      var dn = paceView(B(P({ status: 'done' })), none, [], t);
      var dh = viewPaceProgress(dn, B(P({ status: 'done' })));
      out.done = [dn.state, /Later window:|Earlier window:/.test(dh), /No packs left/.test(dh)];
      // 11: figures from an earlier day still show the rows and the timeline
      var sb = B(P({ today: '2031-03-10' })), sv = paceView(sb, none, [], t), sh = viewPaceProgress(sv, sb);
      out.stale = [sv.state, badgeCount(sv), /These figures are from 10 Mar/.test(sh), /Later window:/.test(sh), /<svg class="tl"/.test(sh)];
      // 12: streak lost reads the same with the keep-longest cells blank
      var s1 = paceView(B(P({ streak: 0, longestStreak: null, keptThisMonth: null })), none, [], t), s2 = paceView(B(P({ streak: 0, longestStreak: null, keptThisMonth: null, streakAtRisk: true })), none, [], t);
      out.streak = [s1.reset, /Streak lost: 0 days[.]/.test(streakLines(s1)), s2.reset];
      // 10: a dropped target line still has its greyed window marker, with no day count
      var ob = B(P({ targetOn: false }), marks.concat([mk('2031-03-11', 'target off', '-')])), ov = paceView(ob, none, [], t), r10 = draw(ob, ov, false);
      var dim = r10.svg.querySelectorAll('line.win.dim'), dtx = Array.prototype.map.call(r10.svg.querySelectorAll('text.dim'), function (x) { return x.textContent; });
      out.dim = [dim.length, dtx, r10.svg.querySelectorAll('polyline.ltgt').length];
      return out;
    }"""
    u2 = pg.evaluate(UNIT2)
    check(u2['g1'] == [4, 5] and u2['min'][0] is True and abs(u2['min'][1] - u2['min'][2]) < 0.11 and abs(u2['min'][1] - u2['min'][3]) > 0.5, 'timeline: minimum line passes through done + gap (not done + behind): %s' % u2['min'])
    check(u2['tgt'][0] is True and abs(u2['tgt'][1] - u2['tgt'][2]) < 0.11, 'timeline: target line today point equals series end + gap: %s' % u2['tgt'])
    check(abs(u2['end'][0] - u2['end'][1]) < 0.11, 'timeline: lines end at done + packs left: %s' % u2['end'])
    check(u2['nm'] == 5 and u2['late'] and all(w >= 24 for w in u2['w']) and all(h >= 24 for h in u2['h']), 'timeline: marks keep their dates (none past Today), same-day marks merge into %s groups, hit zones 24 wide: %s' % (u2['nm'], u2['xs']))
    check(any('weekly' in x and 'minimum line' in x and 'target line' in x for x in u2['titles']), 'timeline: a merged group joins its descriptions: %s' % u2['titles'][1])
    check(not any('0 →' in x for x in u2['l3'][:2]) and "that day's number 3." in u2['l3'][0] and '2 → 5' in u2['l3'][2], 'blank before/after cells give no "0 →": %s' % u2['l3'])
    check(u2['f'] == [3, 0, 5, 0, 2, 1], 'paceView: sessionsToday null falls back to min - owed, else max(min, this device): %s' % u2['f'])
    check(u2['done'] == ['done', False, True], 'done state hides the gap rows: %s' % u2['done'])
    check(u2['stale'] == ['stale', None, True, True, True], 'stale state keeps the rows and timeline with its date line: %s' % u2['stale'])
    check(u2['streak'] == [True, True, False], 'streak 0 with keep-longest blank reads as lost unless at risk: %s' % u2['streak'])
    check(u2['dim'] == [1, ['Earlier window'], 0], 'dropped target line keeps a greyed earlier window marker with no figure: %s' % u2['dim'])
    pg.screenshot(path='shots/01-today.png', full_page=True)
    pg.click('text=Start')
    # Review of 4.1.1 (rc 1 -> Seq 8, answer is 'ABC'[8%3] = 'C'). Answer it wrong with A.
    check(pg.is_visible('text=4.1.1 · review'), 'review comes first')
    NOPACE = lambda where: check(not re.search(r'behind|owed|arrears|streak', pg.inner_text('body').lower()), 'no pace words on the ' + where)
    NOPACE('question screen')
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
    NOPACE('teach card')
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
    badge_before = last_badge(pg)
    check(badge_before is not None and badge_before > 0, 'badge before closing the lesson: %s' % badge_before)
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', lambda r: r.abort())  # keep the close on this device only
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
    NOPACE('close screen')
    pg.screenshot(path='shots/05-close.png', full_page=True)
    pg.click('text=Continue')
    check(pg.is_visible('text=Lesson saved. What next?'), 'what-next card')
    NOPACE('what-next card')
    check(last_badge(pg) == badge_before - 1, 'closing a lesson lowers the badge by one before sync: %s -> %s' % (badge_before, last_badge(pg)))
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', relay)
    pg.evaluate("window.dispatchEvent(new Event('online'))")
    pg.wait_for_selector('text=Synced', timeout=10000)
    pn = now_of(dump())
    check(last_badge(pg) == badge_before - 1 and rnd(pn['Owed today']) == badge_before - 1, 'after sync the badge stays one lower and matches Pace Now: %s vs %s' % (last_badge(pg), pn['Owed today']))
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
    # ---------- opening from a reminder (sheet unreachable, device copy only) ----------
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', lambda r: r.abort())
    CLEAR = "S.sess = null; persist(); render();"
    SET_DUE = "(function (d) { Object.keys(S.local.progress).forEach(function (k) { if (S.local.progress[k].status === 'Learned') S.local.progress[k].nextReview = d; }); persist(); })(%s)"
    pg.evaluate(CLEAR)
    pg.evaluate(SET_DUE % "'2000-01-01'")
    check(pg.evaluate('dueReviews().length') > 0, 'a review is due on this device for the open tests')
    pg.goto(BASE + '?open=start'); pg.wait_for_function('window.S && S.ready')
    pg.wait_for_selector('text=4.1.1 · review', timeout=8000)
    check(pg.evaluate('!!S.sess') and 'open=' not in pg.url, 'open=start starts a session and the address no longer holds open: %s' % pg.url)
    # a session already open carries on: answer one question, then arrive with open=reviews
    pg.click('.opt[data-l=A]'); pg.click('[data-a=xsubmit]')
    q_before = pg.evaluate('JSON.stringify([S.sess.i, S.sess.steps.length, S.sess.startedAt, S.sess.answers.length])')
    pg.goto(BASE + '?open=reviews'); pg.wait_for_function('window.S && S.ready')
    check(pg.evaluate('JSON.stringify([S.sess.i, S.sess.steps.length, S.sess.startedAt, S.sess.answers.length])') == q_before and 'open=' not in pg.url, 'open=reviews with a session open keeps that session at the same question: %s' % q_before)
    pg.evaluate(CLEAR)
    pg.goto(BASE + '?open=reviews'); pg.wait_for_function('window.S && S.ready')
    check(pg.evaluate('!!S.sess && S.sess.mode') == 'reviews' and not pg.evaluate("S.sess.steps.some(function (x) { return x.t === 'teach'; })"), 'open=reviews with a review due starts a reviews session')
    pg.evaluate(CLEAR)
    pg.evaluate(SET_DUE % "'2099-01-01'")
    check(pg.evaluate('dueReviews().length') == 0, 'no review is due after clearing them')
    pg.goto(BASE + '?open=reviews'); pg.wait_for_function('window.S && S.ready')
    check(pg.evaluate('!!S.sess && S.sess.mode') != 'reviews' and pg.evaluate('!!S.sess'), 'open=reviews with none due starts a start session instead')
    pg.evaluate(CLEAR)
    # the message path from the service worker
    pg.click('nav >> text=Today')
    pg.evaluate("openFromNote('')")
    check(not pg.evaluate('!!S.sess') and pg.is_visible('section.pace'), "openFromNote('') stays on Today with no session")
    pg.evaluate("openFromNote('start')")
    check(pg.evaluate('!!S.sess') and pg.is_visible('text=Stop for now'), "openFromNote('start') from Today starts a session")
    pg.evaluate(CLEAR)
    pg.evaluate("navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { t: 'open', open: 'start' } }))")
    check(pg.evaluate('!!S.sess'), 'a message event from the worker with open=start starts a session')
    pg.evaluate(CLEAR)
    # the icon number is put back when the app returns to the front
    pg.evaluate("window.__b2 = []; navigator.setAppBadge = function (n) { window.__b2.push(n); return Promise.resolve(); }; navigator.clearAppBadge = function () { window.__b2.push(0); return Promise.resolve(); }; BADGE.last = badgeCount(S.view) || 0;")
    pg.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); pg.wait_for_timeout(200)
    pg.click('nav >> text=Settings')
    # typed text and the return to the app happen in one task, so no other repaint can interfere; sync-on-return (which repaints) is held still
    kept = pg.evaluate("""() => {
      var el = document.getElementById('connText'); el.value = 'typed text kept';
      window.__b2 = []; window.__sy = sync; sync = function () { return Promise.resolve(); }; BADGE.last = badgeCount(S.view) || 0;
      document.dispatchEvent(new Event('visibilitychange'));
      sync = window.__sy;
      return [document.getElementById('connText') === el, document.getElementById('connText').value];
    }""")
    check(kept == [True, 'typed text kept'], 'text typed into an input survives returning to the app: %s' % kept)
    check(len(pg.evaluate('window.__b2')) == 1, 'returning to the app applies its own icon number once more: %s' % pg.evaluate('window.__b2'))
    # when the board view cannot be built, the icon number is cleared
    pg.evaluate("window.__b2 = []; window.__bv = boardView; boardView = function () { throw new Error('no view'); }; BADGE.last = 3; render();")
    check(pg.evaluate('window.__b2') == [0], 'a board view that cannot be built clears the icon number: %s' % pg.evaluate('window.__b2'))
    pg.evaluate("boardView = window.__bv; render();")
    ctx.unroute('https://script.google.com/**'); ctx.route('https://script.google.com/**', relay)
    # demo ignores the open parameter
    pgd = b.new_context(viewport={'width': 390, 'height': 844}).new_page()
    pgd.goto(BASE + '?demo&open=start'); pgd.wait_for_selector('text=Sample data')
    check(pgd.evaluate('S.demo && !S.sess') and pgd.is_visible('section.pace'), 'demo ignores open=start: sample Today, no session')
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
    HINT = 'text=Reminders come from the sheet at the times set there. The number on the icon is the sessions still owed today; it changes when a reminder arrives and when the app is open.'
    check(q.is_visible(HINT) and q.locator(HINT).bounding_box()['y'] > q.locator('text=Notifications on this device:').bounding_box()['y'], 'settings hint about reminders shows under the on/off line')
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
    # a badge call that throws, and one that rejects, never reach the page as errors
    for how in ('throw', 'reject'):
        cb = b.new_context(viewport={'width': 390, 'height': 844}, timezone_id='Asia/Singapore')
        cb.route('https://script.google.com/**', relay)
        cb.add_init_script("window.__n = 0; navigator.setAppBadge = function () { window.__n++; %s }; navigator.clearAppBadge = function () { window.__n++; %s };" % (
            ("throw new Error('no badge');",) * 2 if how == 'throw' else ("return Promise.reject(new Error('no badge'));",) * 2))
        cb.add_init_script("localStorage.setItem('cfa.conn', JSON.stringify({ url: 'https://script.google.com/macros/s/TEST/exec', key: %s }));" % json.dumps(KEY))
        qb = cb.new_page(); berrs = []
        qb.on('pageerror', lambda e: berrs.append(str(e)))
        qb.goto(BASE); qb.wait_for_selector('section.pace .big', timeout=10000); qb.wait_for_timeout(300)
        check(qb.evaluate('window.__n') >= 1 and not berrs, 'a badge call that does %ss causes no page error (%d calls): %s' % (how, qb.evaluate('window.__n'), berrs))
        cb.close()
    check(not errs, 'no page errors: %s' % errs)
    b.close()
print('%d failed' % len(fails))
sys.exit(1 if fails else 0)
