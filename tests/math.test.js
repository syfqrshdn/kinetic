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

test('APP_VERSION is v1.8 and localStorage keys preserved', () => {
  assert.strictEqual(vm.runInContext('APP_VERSION', sandbox), 'v1.8');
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
  assert.deepStrictEqual(Array.from(sq), ['raw', 'sleeves', 'grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(dl), ['raw', 'grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(bp), ['grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(pu), ['grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(dp), ['grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(mu), ['tech', 'miss']);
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


test('v1.8 Generalized Levers: Top 1-5, Polarized Ascending, Cluster & Fatigued Single (MU locked fresh)', () => {
  const ascRpes = vm.runInContext("buildCompWorkingRpes({ liftId: 'sbd_sq', sets: 3, reps: '4', mode: 'RPE', val: 6.0, progStyle: 'ascending' })", sandbox);
  assert.deepStrictEqual(Array.from(ascRpes), [5.0, 5.5, 6.0]);
  const clusPct = vm.runInContext("clusterPct1RM(3, 6.5, 'sbd_dl')", sandbox);
  const stdPct = vm.runInContext("pct1RM(3, 6.5, 'sbd_dl')", sandbox);
  assert(clusPct > stdPct + 2.0, `Expected Cluster 3@6.5 (${clusPct}%) > Standard (${stdPct}%)`);
  const muGuard = vm.runInContext("enforceLiftGuardrails({ liftId: 'sl_mu', topSingle: true, topReps: 5, topPos: 'fatigued', topRpe: 9.0, sets: 3, reps: '5', mode: 'RPE', val: 8.5, progStyle: 'cluster' })", sandbox);
  assert.strictEqual(muGuard.topPos, 'fresh');
  assert.strictEqual(muGuard.topReps, 3);
  assert.strictEqual(muGuard.reps, '3');
  assert.strictEqual(muGuard.topRpe, 8.0);
  const fatSug = vm.runInContext("suggestSlotW({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fatigued', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0 })", sandbox);
  const frsSug = vm.runInContext("suggestSlotW({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0 })", sandbox);
  assert(fatSug.topW < frsSug.topW, `Expected Fatigued 1x1 (${fatSug.topW}) < Fresh 1x1 (${frsSug.topW})`);
});

test('v1.8 5 Passive Telemetry Signals & 3-Tier Coach Control (Strict / Guided / Full Auto)', () => {
  vm.runInContext(`(() => {
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    const now = Date.now();
    // 1) Set-1 overshoot while back-offs stay clean => Full Auto deploys Fatigued 1x1 on Bench
    U.history = [
      { id: 't2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 55, readiness: { status: 'green', score: 90, ci: { joints: { Elbow: 1 } } },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 9.0, targetRpe: 7.5, top: true, loggedAt: now - 300000 },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false, loggedAt: now - 150000 }
        ] }] },
      { id: 't1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 55, readiness: { status: 'green', score: 90, ci: { joints: { Elbow: 1 } } },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 8.5, targetRpe: 7.5, top: true, loggedAt: now - 300000 },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false, loggedAt: now - 150000 }
        ] }] }
    ];
  })();`, sandbox);
  const fullBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(fullBp.coachRule, 'fatigued_single');
  assert.strictEqual(fullBp.topPos, 'fatigued');

  // 2) Strict mode leaves slot untouched even with same telemetry, unless Full Auto Today override is ON
  vm.runInContext("U.profile.coachStyle = 'strict';", sandbox);
  const strictBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(strictBp.topPos, 'fresh');
  const fullTodayBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, true)", sandbox);
  assert.strictEqual(fullTodayBp.topPos, 'fatigued');

  // 3) Delayed Joint-Watch flare (+2.0 jump within 48h) + Intra-session drop-off detection
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.coachStyle = 'full';
    U.history = [
      { id: 'j2', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 85, ci: { joints: { Elbow: 3.5 } } }, exercises: [] },
      { id: 'j1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90, ci: { joints: { Elbow: 1.0 } } },
        exercises: [{ liftId: 'sl_dip', compKey: 'dip', isSbd: true, isComp: true, usesBW: true, effortType: 'RPE', sets: [
          { weight: 40, planW: 45, reps: 3, effort: 6.0, targetRpe: 6.0, top: false, loggedAt: now - 200000 },
          { weight: 40, planW: 45, reps: 3, effort: 8.0, targetRpe: 6.0, top: false, loggedAt: now - 120000 }
        ] }] }
    ];
  })();`, sandbox);
  const dipTel = vm.runInContext("analyzeLiftHistory('dip', U)", sandbox);
  assert.strictEqual(dipTel.delayedJointFlare, true);
  assert.strictEqual(dipTel.rushedRest, true);
  assert(dipTel.avgIntraDropPct >= 4.0, `Expected intra-session drop >= 4%, got ${dipTel.avgIntraDropPct}`);
  assert(dipTel.avgLoadRealization < 0.98, `Expected load realization < 0.98, got ${dipTel.avgLoadRealization}`);
  const dipSlot = vm.runInContext("evaluateAdaptiveSlot('dip', { liftId: 'sl_dip', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(dipSlot.progStyle, 'ascending');
  assert.strictEqual(dipSlot.coachRule, 'joint_asc');
});

console.log(`\nAll ${passed} KINETIC v1.8 math & coaching tests passed!`);
