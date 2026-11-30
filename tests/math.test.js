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

test('APP_VERSION is v1.8.1 and localStorage keys preserved', () => {
  assert.strictEqual(vm.runInContext('APP_VERSION', sandbox), 'v1.8.1');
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


test('v1.8.1 Audit Fixes: Miss counter, Ascending non-false-positive creep & Autoreg staircase preservation', () => {
  // 1) Repeated Miss sets are counted before filtering e1RM and trigger rebuild
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.history = [
      { id: 'm2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 175, planW: 175, reps: 1, effort: 10, targetRpe: 8.0, top: true, ctxTag: 'miss' }] }] },
      { id: 'm1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 175, planW: 175, reps: 1, effort: 10, targetRpe: 8.0, top: true, ctxTag: 'miss' }] }] }
    ];
  })();`, sandbox);
  const sqTel = vm.runInContext("analyzeLiftHistory('squat', U)", sandbox);
  assert.strictEqual(sqTel.recentMissCount, 2);
  const sqSlot = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(sqSlot.coachRule, 'miss');
  assert.strictEqual(sqSlot.topReps, 0);
  assert.strictEqual(sqSlot.progStyle, 'ascending');

  // 2) Intentional Ascending Sets (5.0 -> 6.0 -> 7.0 on target) must NOT trigger false RPE creep / Cluster swap
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [
      { id: 'a1', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 77.5, planW: 77.5, reps: 4, effort: 5.0, targetRpe: 5.0, top: false, asc: true },
          { weight: 80.0, planW: 80.0, reps: 4, effort: 6.0, targetRpe: 6.0, top: false, asc: true },
          { weight: 82.5, planW: 82.5, reps: 4, effort: 7.0, targetRpe: 7.0, top: false, asc: true }
        ] }] }
    ];
  })();`, sandbox);
  const bpTel = vm.runInContext("analyzeLiftHistory('bench', U)", sandbox);
  assert.strictEqual(bpTel.avgIntraRpeCreep, 0);

  // 3) Autoregulation preserves Ascending staircase + Fatigued Single differential instead of flattening
  vm.runInContext(`(() => {
    U.activeSession = {
      bw: 74, readiness: { status: 'green', score: 90 },
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, usesBW: false, etype: 'RPE',
        sets: [
          { w: 140, planW: 140, r: 3, planR: 3, e: 7.0, planE: 5.5, dn: true, top: false, asc: true, custom: false },
          { w: 145, planW: 145, r: 3, planR: 3, e: 6.0, planE: 6.0, dn: false, top: false, asc: true, custom: false },
          { w: 150, planW: 150, r: 3, planR: 3, e: 6.5, planE: 6.5, dn: false, top: false, asc: true, custom: false },
          { w: 162.5, planW: 162.5, r: 1, planR: 1, e: 7.5, planE: 7.5, dn: false, top: true, topPos: 'fatigued', custom: false }
        ]
      }]
    };
    const e = U.activeSession.exercises[0];
    const liveSysE1 = 140 / (pct1RM(3, 7.0, 'sbd_sq') / 100);
    recalcRemainingAutoSets(e, { targetSi: 1, type: 'drop', liveSysE1 }, false);
  })();`, sandbox);
  const ws = vm.runInContext("U.activeSession.exercises[0].sets.map(s => s.w)", sandbox);
  assert(ws[1] < ws[2] && ws[2] < ws[3], `Expected ascending staircase + fatigued single preserved, got ${JSON.stringify(ws)}`);
  vm.runInContext("U.activeSession = null;", sandbox);
});

test('v1.8.1 Composable Multi-Lever Blending: Polarized Ascending + Fatigued 1x1 & Tech -> Pause Variation', () => {
  // 1) Set-1 overshoot + tight clock blends Polarized Ascending WITH Fatigued 1x1
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 45;
    U.history = [
      { id: 'b2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 44, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 9.0, targetRpe: 7.5, top: true },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false }
        ] }] },
      { id: 'b1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 44, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 8.5, targetRpe: 7.5, top: true },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false }
        ] }] }
    ];
  })();`, sandbox);
  const blendBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(blendBp.topPos, 'fatigued');
  assert.strictEqual(blendBp.progStyle, 'ascending');

  // 2) Repeated Tech slips on Squat rotates to Pause Squat + Polarized Ascending
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.timeCap = 60;
    U.history = [
      { id: 'tk2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 55, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 155, planW: 155, reps: 3, effort: 7.0, targetRpe: 7.0, ctxTag: 'tech' }] }] },
      { id: 'tk1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 55, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 155, planW: 155, reps: 3, effort: 7.0, targetRpe: 7.0, ctxTag: 'tech' }] }] }
    ];
  })();`, sandbox);
  const techSq = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(techSq.liftId, 'sbd_psq');
  assert.strictEqual(techSq.progStyle, 'ascending');
  assert.strictEqual(techSq.topReps, 0);
});

test('v1.8.1 Per-Lift Context Factors: Local Recovery, Trailing Deadlift Cluster, Secondary DUP & Rolling BW Cap', () => {
  // 1) Local Muscle Recovery: Fatigued Quads (trained 3h ago) downgrades Squat even on Green Readiness, while Bench stays untouched
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.history = [
      { id: 'loc1', date: new Date(now - 3*36e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', muscle: 'Quads', eimdTier: 'High', effortType: 'RIR', sets: [
          { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }
        ] }] }
    ];
  })();`, sandbox);
  const fatSq = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  const freshBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(fatSq.coachRule, 'local_rec');
  assert.strictEqual(fatSq.topReps, 0);
  assert.strictEqual(freshBp.coachRule, null);

  // 2) Trailing Deadlift (after Squat) blends Cluster Sets + -0.5 top RPE; Secondary Touch drops top single & ascends
  vm.runInContext("U.history = [];", sandbox);
  const trailDl = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, { slotIdx: 1, occIdx: 0, totalFreq: 1, hasPriorHeavy: true })", sandbox);
  assert.strictEqual(trailDl.progStyle, 'cluster');
  assert.strictEqual(trailDl.topRpe, 7.5);
  const secBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, { slotIdx: 0, occIdx: 1, totalFreq: 2, hasPriorHeavy: false })", sandbox);
  assert.strictEqual(secBp.topReps, 0);
  assert.strictEqual(secBp.progStyle, 'ascending');

  // 3) Rolling BW Shift (+2.2kg over 10d) on Weighted Dip caps top RPE <= 7.5 & blends Ascending
  vm.runInContext(`(() => {
    const now = Date.now();
    state.ci.bw = 76.2;
    U.history = [
      { id: 'bw2', date: new Date(now - 2*864e5).toISOString(), bw: 76.2, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 }, exercises: [] },
      { id: 'bw1', date: new Date(now - 10*864e5).toISOString(), bw: 74.0, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 90 }, exercises: [] }
    ];
  })();`, sandbox);
  const bwDip = vm.runInContext("evaluateAdaptiveSlot('dip', { liftId: 'sl_dip', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.5, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(bwDip.topRpe, 7.5);
  assert.strictEqual(bwDip.progStyle, 'ascending');
  vm.runInContext("state.ci.bw = 74;", sandbox);
});

console.log(`\nAll ${passed} KINETIC v1.8.1 math & coaching tests passed!`);
