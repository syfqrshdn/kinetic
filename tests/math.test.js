const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const htmlPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
assert(scriptMatch, 'Could not locate inline <script> inside index.html');

const store = {};
const sandbox = {
  console,
  Date,
  Math,
  JSON,
  Number,
  String,
  Array,
  Object,
  Map,
  Set,
  RegExp,
  Error,
  URL,
  Blob: class {},
  setTimeout: () => 0,
  clearTimeout: () => {},
  setInterval: () => 0,
  clearInterval: () => {},
  requestAnimationFrame: fn => fn(),
  localStorage: {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: k => { delete store[k]; }
  },
  navigator: {},
  location: { protocol: 'file:', hostname: '', href: 'file:///index.html', reload: () => {} },
  window: {
    addEventListener: () => {},
    scrollTo: () => {},
    scrollY: 0,
    location: { href: 'file:///index.html', replace: () => {}, reload: () => {} }
  },
  document: {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    createElement: () => ({ style: {}, setAttribute: () => {}, remove: () => {}, click: () => {}, closest: () => null }),
    body: { style: {}, appendChild: () => {} },
    hidden: false
  }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(scriptMatch[1], sandbox);

// Boot a fresh test user
vm.runInContext(`
  activeId = 'test_user';
  U = blankUser('test_user', 'Test');
  U.profile.trainMode = 'hybrid';
  U.profile.isPowerlifter = true;
  U.profile.bw = 74;
  U.sbdBaselines.squat = 180;
  U.sbdBaselines.bench = 100;
  U.sbdBaselines.deadlift = 200;
  U.sbdBaselines.muscleup = 15;
  U.sbdBaselines.pullup = 45;
  U.sbdBaselines.dip = 60;
`, sandbox);

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('✓', name);
}

test('APP_VERSION is v1.7.1 and localStorage keys preserved', () => {
  assert.strictEqual(vm.runInContext('APP_VERSION', sandbox), 'v1.7.1');
  assert.strictEqual(vm.runInContext('K_REG', sandbox), 'kinetic_accounts_v8');
  assert.strictEqual(vm.runInContext('K_ACT', sandbox), 'kinetic_active_v8');
  assert.strictEqual(vm.runInContext('K_PFX', sandbox), 'kinetic_u_');
});

test('Per-lift context tags match exact lift rules', () => {
  const sq = vm.runInContext("allowedCtxTagsForLift('squat').map(x => x[0])", sandbox);
  const dl = vm.runInContext("allowedCtxTagsForLift('deadlift').map(x => x[0])", sandbox);
  const bp = vm.runInContext("allowedCtxTagsForLift('bench').map(x => x[0])", sandbox);
  const pu = vm.runInContext("allowedCtxTagsForLift('pullup').map(x => x[0])", sandbox);
  const dp = vm.runInContext("allowedCtxTagsForLift('dip').map(x => x[0])", sandbox);
  const mu = vm.runInContext("allowedCtxTagsForLift('muscleup').map(x => x[0])", sandbox);
  assert.deepStrictEqual(Array.from(sq), ['raw', 'sleeves', 'grind', 'miss']);
  assert.deepStrictEqual(Array.from(dl), ['raw', 'grind', 'miss']);
  assert.deepStrictEqual(Array.from(bp), ['grind', 'miss']);
  assert.deepStrictEqual(Array.from(pu), ['grind', 'miss']);
  assert.deepStrictEqual(Array.from(dp), ['grind', 'miss']);
  assert.deepStrictEqual(Array.from(mu), ['miss']);
});

test('Ballistic Muscle-Up RPE curve is steeper than barbell & guardrails cap <=3 reps / <=8.0 RPE', () => {
  const muPct = vm.runInContext("pct1RM(3, 8.0, 'sl_mu')", sandbox);
  const bpPct = vm.runInContext("pct1RM(3, 8.0, 'sbd_bp')", sandbox);
  assert(muPct < bpPct - 3, `Expected MU 3@8 (${muPct}%) to be significantly lower than Bench (${bpPct}%)`);
  const guarded = vm.runInContext("enforceLiftGuardrails({ liftId: 'sl_mu', reps: '6', topSingle: true, topRpe: 9.5, mode: 'RPE', val: 9.0 })", sandbox);
  assert.strictEqual(guarded.reps, '3');
  assert.strictEqual(guarded.topRpe, 8.0);
  assert.strictEqual(guarded.val, 8.0);
});

test('Next session load selection prioritizes last session e1RM over static baseline', () => {
  vm.runInContext(`
    U.sbdBaselines.squat = 160;
    U.sbdBaselines.updatedAt = { squat: Date.now() - 86400000 * 10 };
    U.history = [{
      id: 'h1', date: new Date(Date.now() - 86400000).toISOString(), bw: 74, unit: 'kg', totalSets: 1,
      exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, e1rm: 200 }] }]
    }];
  `, sandbox);
  const liveAnchor = vm.runInContext("anchor1RM('squat')", sandbox);
  assert(liveAnchor >= 197.5 && liveAnchor <= 202.5, `Expected live anchor ~200kg from last session, got ${liveAnchor}`);
});

test('Main-lift-only tonnage excludes variations and missed sets', () => {
  const tons = vm.runInContext(`
    sessionMainLiftTonnages({
      bw: 74,
      exercises: [
        { liftId: 'sbd_sq', isSbd: true, sets: [{ weight: 150, reps: 3, ctxTag: null }, { weight: 180, reps: 1, ctxTag: 'miss' }] },
        { liftId: 'sbd_psq', isSbd: true, sets: [{ weight: 140, reps: 3, ctxTag: null }] },
        { liftId: 'sl_pu', isComp: true, usesBW: true, sets: [{ weight: 26, reps: 5, ctxTag: null }] }
      ]
    })
  `, sandbox);
  assert.strictEqual(tons.squat, 450);
  assert.strictEqual(tons.pullup, 500);
  assert.strictEqual(tons.bench, undefined);
});

test('Smart Rest Timer adapts to exercise, RPE, set count in Auto mode & honors Manual up to 5m', () => {
  const iso = vm.runInContext("smartRestForSet({ isSbd: false, cenMult: 0.75, etype: 'RIR', sets: [1,2] }, { e: 2, top: false }, 0, null)", sandbox);
  const compTop = vm.runInContext("smartRestForSet({ isSbd: true, cenMult: 1.35, etype: 'RPE', sets: [1,2,3] }, { e: 9.0, top: true }, 0, null)", sandbox);
  const set3 = vm.runInContext("smartRestForSet({ isSbd: true, cenMult: 1.35, etype: 'RPE', sets: [1,2,3,4] }, { e: 8.0, top: false }, 2, null)", sandbox);
  assert(compTop.sec > iso.sec + 60, `Expected comp top single (${compTop.sec}s) >> isolation (${iso.sec}s)`);
  assert(set3.sec >= 210, `Expected late comp set 3 rest >= 210s, got ${set3.sec}s`);

  vm.runInContext("U.profile.restMode = 'manual'; U.profile.manualRestSec = 300;", sandbox);
  const man = vm.runInContext("smartRestForSet({ isSbd: false, cenMult: 0.75, etype: 'RIR', sets: [1] }, { e: 3, top: false }, 0, null)", sandbox);
  assert.strictEqual(man.sec, 300);
  vm.runInContext("U.profile.restMode = 'auto';", sandbox);
});

test('Weekday-aware Auto-Arrange computes real recovery hour gaps', () => {
  const gap24 = vm.runInContext("pairGapHours(0, 1, [{ weekday: 0 }, { weekday: 1 }, { weekday: 4 }])", sandbox);
  const gap72 = vm.runInContext("pairGapHours(1, 2, [{ weekday: 0 }, { weekday: 1 }, { weekday: 4 }])", sandbox);
  assert.strictEqual(gap24, 24);
  assert.strictEqual(gap72, 72);
});


test('Optional Unilateral (Separate L & R) applies to Machine, Cable, Dumbbell with side-switch rest & 0.5x per-side weighting', () => {
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('ex_l3'))", sandbox), true);
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('ex_b1'))", sandbox), true);
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('ex_q4'))", sandbox), true);
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('sbd_sq'))", sandbox), false);
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('ex_l5'))", sandbox), false);
  const swRest = vm.runInContext("smartRestForSet({ isSbd: false, cenMult: 0.75, etype: 'RIR', sets: [{ e: 1, side: 'L', dn: true }, { e: 1, side: 'R', dn: false }] }, { e: 1, side: 'L' }, 0, null)", sandbox);
  assert.strictEqual(swRest.sec, 30);
  const fullRest = vm.runInContext("smartRestForSet({ isSbd: false, cenMult: 0.75, etype: 'RIR', sets: [{ e: 1, side: 'L', dn: true }, { e: 1, side: 'R', dn: true }, { e: 1, side: 'L', dn: false }] }, { e: 1, side: 'R' }, 1, null)", sandbox);
  assert(fullRest.sec >= 75, `Expected full rest after R, got ${fullRest.sec}s`);
  assert.strictEqual(vm.runInContext("setWeightFactor({ side: 'L' }) + setWeightFactor({ side: 'R' })", sandbox), 1.0);
});

console.log(`\nAll ${passed} KINETIC v1.7.1 math & coaching tests passed!`);
