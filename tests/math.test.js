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
    getElementById: id => (id === 'app' || id === 'mSheet' ? { innerHTML: '' } : id === 'mBack' ? { classList: { add: () => {}, remove: () => {} } } : null),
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

test('APP_VERSION is v1.19.0 and localStorage keys preserved', () => {
  assert.strictEqual(vm.runInContext('APP_VERSION', sandbox), 'v1.19.0');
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
  assert.deepStrictEqual(Array.from(sq), ['sleeveless', 'beltless', 'grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(dl), ['beltless', 'straps', 'grind', 'tech', 'miss']);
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


test('v1.8 Generalized Levers: Top 1-5, Polarized Ascending, Cluster & Fresh-Only Top Sets', () => {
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
  const bpGuard = vm.runInContext("enforceLiftGuardrails({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fatigued', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0 })", sandbox);
  assert.strictEqual(bpGuard.topPos, 'fresh', 'All lifts must normalize legacy fatigued topPos to fresh');
  assert.strictEqual(vm.runInContext("slotTopPos({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fatigued' })", sandbox), 'fresh');
  const legSug = vm.runInContext("suggestSlotW({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fatigued', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0 })", sandbox);
  const frsSug = vm.runInContext("suggestSlotW({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0 })", sandbox);
  assert.strictEqual(legSug.topW, frsSug.topW, `Expected legacy fatigued slot to compute fresh top weight (${frsSug.topW}), got ${legSug.topW}`);
});

test('v1.8 5 Passive Telemetry Signals & 3-Tier Coach Control (Strict / Guided / Full Auto)', () => {
  vm.runInContext(`(() => {
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    const now = Date.now();
    // 1) Set-1 overshoot while back-offs stay clean => Full Auto keeps top set fresh & eases topRpe -0.5 (floor 6.5)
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
  assert.strictEqual(fullBp.coachRule, 'set1_ease');
  assert.strictEqual(fullBp.topPos, 'fresh');
  assert.strictEqual(fullBp.topRpe, 7.0);
  // Floor check: topRpe never eases below 6.5
  const floorBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 6.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(floorBp.topRpe, 6.5);

  // 2) Strict mode leaves slot untouched even with same telemetry, unless Full Auto Today override is ON
  vm.runInContext("U.profile.coachStyle = 'strict';", sandbox);
  const strictBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(strictBp.topPos, 'fresh');
  assert.strictEqual(strictBp.topRpe, 7.5);
  const fullTodayBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, true)", sandbox);
  assert.strictEqual(fullTodayBp.coachRule, 'set1_ease');
  assert.strictEqual(fullTodayBp.topPos, 'fresh');
  assert.strictEqual(fullTodayBp.topRpe, 7.0);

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

  // 3) Autoregulation preserves Ascending staircase + legacy fatigued top-set differential instead of flattening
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
  assert(ws[1] < ws[2] && ws[2] < ws[3], `Expected ascending staircase preserved, got ${JSON.stringify(ws)}`);
  vm.runInContext("U.activeSession = null;", sandbox);
});

test('v1.8.1 Composable Multi-Lever Blending: Polarized Ascending + Fresh Set-1 Ease & Tech -> Pause Variation', () => {
  // 1) Set-1 overshoot + tight clock blends Polarized Ascending WITH fresh set1_ease (-0.5 topRpe)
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
  assert.strictEqual(blendBp.topPos, 'fresh');
  assert.strictEqual(blendBp.topRpe, 7.0);
  assert.strictEqual(blendBp.coachRule, 'set1_ease');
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
  assert.strictEqual(techSq.liftId, 'sbd_sq', 'Variation suggestion is non-mandatory by default even in Full Auto');
  assert.strictEqual(techSq.suggestedVar.liftId, 'sbd_psq');
  assert.strictEqual(techSq.progStyle, 'ascending');
  assert.strictEqual(techSq.topReps, 0);
  const techSqAcc = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 90, cappedPatterns: new Set() }, false, U, false, { slotIdx: 0, occIdx: 0, totalFreq: 1, hasPriorHeavy: false, acceptVarId: 'sbd_psq' })", sandbox);
  assert.strictEqual(techSqAcc.liftId, 'sbd_psq', 'Accepting optional suggestion switches to Pause Squat');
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
  const fatSqGreen = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  const fatSqAmber = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'amber', score: 66, cappedPatterns: new Set() }, false, U, false)", sandbox);
  const fatSqOpt = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, { slotIdx: 0, occIdx: 0, totalFreq: 1, hasPriorHeavy: false, acceptLocalEase: true })", sandbox);
  const freshBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(fatSqGreen.coachRule, null, 'Green check-in stays in charge (local recovery <50% is advisory only)');
  assert(fatSqGreen.localRecAdvisory && fatSqGreen.localRecAdvisory.pct < 50, 'Advisory object must surface when Quads <50% after multi-set work');
  assert.strictEqual(fatSqAmber.coachRule, 'local_rec', 'Amber check-in + <50% local recovery auto-applies submax skill');
  assert.strictEqual(fatSqAmber.topReps, 0);
  assert.strictEqual(fatSqOpt.coachRule, 'local_rec', 'Opt-in Ease Today applies submax skill on Green day');
  assert.strictEqual(freshBp.coachRule, null);
  assert.strictEqual(freshBp.localRecAdvisory, null);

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


test('v1.9 Machine Loading Config: Plate vs Pin-Loaded, Independent KG/LB Pin Units & Cross-Unit Normalization', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.exConfig = {};
  })();`, sandbox);
  // Hack Squat defaults to Plate-Loaded (kg, 2.5 step); Leg Extension defaults to Pin-Loaded (kg, 5 step)
  const hackCfg = vm.runInContext("getExLoadConfig('ex_q1', U)", sandbox);
  const legExtCfg = vm.runInContext("getExLoadConfig('ex_q4', U)", sandbox);
  assert.strictEqual(hackCfg.loadType, 'plate');
  assert.strictEqual(hackCfg.step, 2.5);
  assert.strictEqual(legExtCfg.loadType, 'pin');
  assert.strictEqual(legExtCfg.unit, 'kg');
  assert.strictEqual(legExtCfg.step, 5);

  // Override Cable Pushdown to Pin-Loaded LB (10 lb jump) while global profile remains KG
  vm.runInContext(`(() => {
    U.exConfig['tri_pd_bar'] = { loadType: 'pin', pinUnit: 'lb', pinStep: 10 };
  })();`, sandbox);
  const pdCfg = vm.runInContext("getExLoadConfig('tri_pd_bar', U)", sandbox);
  assert.strictEqual(pdCfg.loadType, 'pin');
  assert.strictEqual(pdCfg.unit, 'lb');
  assert.strictEqual(pdCfg.step, 10);
  assert.strictEqual(vm.runInContext("exUnit('tri_pd_bar')", sandbox), 'lb');
  const convLb = vm.runInContext("convertUnitVal(50, 'kg', 'lb')", sandbox);
  assert(convLb > 109 && convLb < 111, `Expected 50kg ~= 110.23lb, got ${convLb}`);
});

test('v1.9 Telemetry-Driven Accessory DDP: Load Bump, +1 Rep, Micro-Rep Bridge, L/R Limiting Side & Strict Toggle', () => {
  // 1) Hitting top of rep range cleanly bumps load & resets to lo; below ceiling climbs +1 rep
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.profile.strictAccDdp = false;
    U.exConfig = { ex_q1: { loadType: 'plate' }, tri_pd_bar: { loadType: 'pin', pinUnit: 'lb', pinStep: 10 } };
    U.history = [
      { id: 'd1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [
          { liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [
            { weight: 80, reps: 10, effort: 1.0, targetRpe: 9.0 },
            { weight: 80, reps: 8, effort: 1.0, targetRpe: 9.0 }
          ] },
          { liftId: 'tri_pd_bar', name: 'Cable Tricep Pushdown', unit: 'lb', loadType: 'pin', effortType: 'RIR', sets: [
            { weight: 50, reps: 10, effort: 1.0, targetRpe: 9.0 }
          ] },
          { liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', unilateral: true, sets: [
            { weight: 14, reps: 10, effort: 1.0, side: 'L' },
            { weight: 14, reps: 8, effort: 1.5, side: 'R' }
          ] }
        ] }
    ];
  })();`, sandbox);
  const hackDdp = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 2, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(hackDdp.rows[0].w, 82.5);
  assert.strictEqual(hackDdp.rows[0].r, 6);
  assert.strictEqual(hackDdp.rows[1].w, 80);
  assert.strictEqual(hackDdp.rows[1].r, 9);

  // 2) Micro-Rep Bridge: 10 lb jump on 50 lb pin stack is +20% (>7.5%), so ceiling extends 10 -> 12 before bumping
  const pdDdp = vm.runInContext("computeAccessoryTargets({ liftId: 'tri_pd_bar', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('tri_pd_bar'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(pdDdp.exU, 'lb');
  assert.strictEqual(pdDdp.rows[0].w, 50);
  assert.strictEqual(pdDdp.rows[0].r, 11);

  // 3) Unilateral L/R limiting side (R got 8 while L got 10) holds weight & climbs R toward 9 instead of bumping
  const curlDdp = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_b1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1, unilateral: true }, findEx('ex_b1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(curlDdp.rows[0].w, 14);
  assert.strictEqual(curlDdp.rows[0].r, 9);

  // 4) Strict mode freezes DDP when strictAccDdp=false, enables DDP when strictAccDdp=true
  vm.runInContext("U.profile.coachStyle = 'strict'; U.profile.strictAccDdp = false;", sandbox);
  const strictOff = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(strictOff.rows[0].w, 80);
  assert.strictEqual(strictOff.rows[0].r, 10);
  assert.strictEqual(strictOff.ddpAction, 'strict_hold');

  vm.runInContext("U.profile.strictAccDdp = true;", sandbox);
  const strictOn = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(strictOn.rows[0].w, 82.5);
  assert.strictEqual(strictOn.rows[0].r, 6);
});

test('v1.9 Full Auto Evidence-Based Lift Frequency Allocation & Hybrid Slot Budgeting', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.timeCap = 60;
    U.profile.sysSens = 1.0;
    U.profile.jointFlags = [];
    U.sbdPrefs.fastSessions = false;
    U.sbdPrefs.autoExcluded = {}; U.sbdPrefs.autoFreqLock = {};
    U.blockHistory = [];
    U.history = [];
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [], items: [] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [] },
      { id: 'd3', name: 'Day 3', sbdSlots: [], items: [] }
    ];
  })();`, sandbox);
  const plFreq = vm.runInContext("computeAutoCompFreq(U)", sandbox);
  assert.strictEqual(plFreq.freq.deadlift, 1);
  assert.strictEqual(plFreq.freq.squat, 2);
  assert.strictEqual(plFreq.freq.bench, 2);

  // Hybrid 6-lift mode on 3d enforces budget cap (<= 6 total comp slots) and respects Exclude (0x)
  vm.runInContext("U.profile.trainMode = 'hybrid';", sandbox);
  const hybFreq = vm.runInContext("computeAutoCompFreq(U)", sandbox);
  assert(hybFreq.total <= 6, `Expected Hybrid 3d comp slot budget <= 6, got ${hybFreq.total}`);
  vm.runInContext("U.sbdPrefs.autoExcluded = { deadlift: true }; U.sbdPrefs.autoFreqLock = {};", sandbox);
  const exFreq = vm.runInContext("computeAutoCompFreq(U)", sandbox);
  assert.strictEqual(exFreq.freq.deadlift, 0);
  vm.runInContext("U.sbdPrefs.autoExcluded = {}; U.sbdPrefs.autoFreqLock = {}; U.profile.trainMode = 'hybrid';", sandbox);
});

test('v1.9 Passive Block Strategy Memory: Scoring, Cold-Start Protection & Full Auto Plateau Responder', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    // Archive Block 1 (Straight, modest +1.0% over 4 wks, 1 miss -> lower score)
    const bs1 = {
      weekNum: 4, startBaselines: { squat: 170, bench: 100, deadlift: 200 },
      peakWeekByLift: { squat: 4 }, peakSysByLift: { squat: 172 },
      liftTools: { squat: { exposures: 6, progCounts: { straight: 6 }, topCounts: { fresh_1: 6 }, varUses: 0, rpeDriftSum: 3.0, rpeDriftN: 6, missCount: 1, techCount: 0, readySum: 510, readyN: 6 } }
    };
    U.sbdPrefs.freq.squat = 2;
    archiveCompletedBlock(1, bs1, U);
  })();`, sandbox);
  // Cold-start protection: only 1 qualifying block -> ready must be false
  const cold = vm.runInContext("getLiftStrategySummary('squat', U)", sandbox);
  assert.strictEqual(cold.qualifyingCount, 1);
  assert.strictEqual(cold.ready, false);

  // Archive Block 2 (Ascending, clean +4.0% over 3 wks, 0 misses -> clearly best responder)
  vm.runInContext(`(() => {
    const bs2 = {
      weekNum: 3, startBaselines: { squat: 175, bench: 100, deadlift: 200 },
      peakWeekByLift: { squat: 3 }, peakSysByLift: { squat: 182 },
      liftTools: { squat: { exposures: 6, progCounts: { ascending: 6 }, topCounts: { fresh_1: 6 }, varUses: 0, rpeDriftSum: 0.5, rpeDriftN: 6, missCount: 0, techCount: 0, readySum: 540, readyN: 6 } }
    };
    archiveCompletedBlock(2, bs2, U);
  })();`, sandbox);
  const warm = vm.runInContext("getLiftStrategySummary('squat', U)", sandbox);
  assert.strictEqual(warm.ready, true);
  assert.strictEqual(warm.best.blockNum, 2);
  assert.strictEqual(warm.best.progStyle, 'ascending');
  assert(warm.best.score > 10, `Expected high sustainability score, got ${warm.best.score}`);

  // Clean 3-week plateau on Squat in Full Auto deploys proven personal responder (Ascending)
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [
      { id: 'p4', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, planW: 160, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'p3', date: new Date(now - 9*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, planW: 160, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'p2', date: new Date(now - 16*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, planW: 160, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'p1', date: new Date(now - 24*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, planW: 160, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] }
    ];
  })();`, sandbox);
  const platSq = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(platSq.liftId, 'sbd_sq');
  assert.strictEqual(platSq.progStyle, 'ascending');
  assert(platSq.coachNote && platSq.coachNote.includes('Proven Ascending'), `Expected Proven Ascending note, got ${platSq.coachNote}`);
});


test('v1.9 Full Auto Accessories: Sport Priority Pruning, Time-Cap Triage, Pin Protection & Orphan Superset Cleanup', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.timeCap = 60;
    U.sbdPrefs.fastSessions = false;
    U.history = [];
    state.ci.joints = {};
    state.keepAccToday = false;
  })();`, sandbox);
  const res = vm.runInContext(`(() => {
    const day = {
      id: 'd_t', name: 'Day 1',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
      items: [
        { liftId: 'ex_k1', sets: 3, repRange: '10-15', effortType: 'RIR', effort: 1, superset: 'A', pinned: false }, // Calves (Tier 3 PL -> cut)
        { liftId: 'ex_b1', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, superset: 'A', pinned: false }, // Biceps (Tier 3 PL -> cut)
        { liftId: 'ex_q4', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, superset: 'B', pinned: false }, // Quads (Tier 1 PL -> keep)
        { liftId: 'ex_h3', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, superset: 'B', pinned: false }, // Hamstrings (Tier 1 PL -> keep or trim)
        { liftId: 'ex_k3', sets: 2, repRange: '10-15', effortType: 'RIR', effort: 1, superset: null, pinned: true }  // Pinned -> MUST keep!
      ]
    };
    return evaluateAutoAccessories(day, day.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 35, false);
  })()`, sandbox);
  const keptIds = Array.from(res.kept).map(x => x.liftId);
  const cutIds = Array.from(res.cut).map(x => x.liftId);
  assert(keptIds.includes('ex_k3'), 'Pinned accessory must be kept');
  assert(keptIds.includes('ex_q4'), 'High-priority sport accessory (Quads on Squat PL day) must be kept');
  assert(cutIds.includes('ex_k1') && cutIds.includes('ex_b1'), `Expected Tier-3 Calves & Biceps cut on tight 35m PL day, got cut=${JSON.stringify(cutIds)}`);
  assert(res.estMin <= 37, `Expected curated session to fit ~35m budget, got ${res.estMin}m`);
  // If only 1 member of SS-B survived, its orphan superset tag must be cleared
  const ssBKept = Array.from(res.kept).filter(x => x.liftId === 'ex_q4' || x.liftId === 'ex_h3');
  if (ssBKept.length === 1) assert.strictEqual(ssBKept[0].superset, null, 'Orphan superset tag must be stripped');

  // Lean 1-set full-body day (10 accessories x 1 set = ~45m inside 60m cap, Green) must NOT cut Tier-3 lifts unnecessarily
  const leanRes = vm.runInContext(`(() => {
    const day = {
      id: 'd_fb', name: 'Full Body',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: false, topReps: 0, sets: 1, reps: '3', mode: 'RPE', val: 7.0, rest: 120 }],
      items: [
        { liftId: 'ex_g1', sets: 1, repRange: '5-8', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_q4', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_h3', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_a1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_c1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_l1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_s1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_u1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_b1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'tri_oh_cab', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 }
      ]
    };
    return evaluateAutoAccessories(day, day.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 60, false);
  })()`, sandbox);
  assert.strictEqual(leanRes.kept.length, 10, `Expected lean 1-set full-body day inside 60m cap to keep all 10 accessories, got ${leanRes.kept.length}`);
});

test('v1.9 Full Auto Accessories: Keep Mine Setting & Single-Session Keep All Today Override', () => {
  const dayCode = `{
    id: 'd_k', name: 'Day 1',
    sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
    items: [
      { liftId: 'ex_k1', sets: 3, repRange: '10-15', effortType: 'RIR', effort: 1 },
      { liftId: 'ex_b1', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1 }
    ]
  }`;
  // 1) Permanent profile setting fullAutoAcc = 'keep' leaves all selected accessories untouched
  vm.runInContext("U.profile.fullAutoAcc = 'keep';", sandbox);
  const keepPerm = vm.runInContext(`(() => { const d = ${dayCode}; return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 30, false); })()`, sandbox);
  assert.strictEqual(keepPerm.active, false);
  assert.strictEqual(keepPerm.kept.length, 2);

  // 2) Single-session keepAccOverride = true keeps all selected accessories even when profile is 'ai'
  vm.runInContext("U.profile.fullAutoAcc = 'ai';", sandbox);
  const keepToday = vm.runInContext(`(() => { const d = ${dayCode}; return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 30, true); })()`, sandbox);
  assert.strictEqual(keepToday.active, false);
  assert.strictEqual(keepToday.kept.length, 2);
});

test('v1.9 Full Auto Accessories: Empty Comp Day Auto-Pick, Acute Joint Guard & Custom setPlan Slice Safety', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'sl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.timeCap = 60;
    U.history = [];
    state.ci.joints = {};
  })();`, sandbox);
  // 1) Empty Streetlifting day with time remaining -> AI auto-picks sport-matched MPDS accessories
  const autoPick = vm.runInContext(`(() => {
    const d = { id: 'd_sl', name: 'Day 1', sbdSlots: [{ liftId: 'sl_pu', topSingle: true, topReps: 1, topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }], items: [] };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 55, false);
  })()`, sandbox);
  assert.strictEqual(autoPick.autoAdded, true);
  assert(autoPick.kept.length >= 2, `Expected >=2 AI-picked accessories on empty SL day, got ${autoPick.kept.length}`);

  // 2) Acute Joint-Watch (Knee 6.0) drops Quad accessory & setPlan slices cleanly when sets trimmed for time
  vm.runInContext("state.ci.joints = { Knee: 6.0 }; U.profile.trainMode = 'pl';", sandbox);
  const jRes = vm.runInContext(`(() => {
    const d = {
      id: 'd_j', name: 'Day 1',
      sbdSlots: [{ liftId: 'sbd_bp', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
      items: [
        { liftId: 'ex_q4', sets: 2, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_c1', sets: 4, repRange: '8-12', effortType: 'RIR', effort: 1, setPlan: [{ w: 50, r: 10, eff: 1 }, { w: 50, r: 10, eff: 1 }, { w: 50, r: 10, eff: 1 }, { w: 50, r: 10, eff: 1 }] }
      ]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'amber', score: 70, cappedPatterns: new Set(['squat']) }, false, U, false, 24, false);
  })()`, sandbox);
  assert(Array.from(jRes.cut).some(c => c.liftId === 'ex_q4' && c.reason === 'Joint protection'), 'Knee 6.0 must drop Leg Extension');
  const keptPec = Array.from(jRes.kept).find(x => x.liftId === 'ex_c1');
  assert(keptPec && keptPec.sets < 4 && keptPec.setPlan.length === keptPec.sets, 'Trimmed accessory must slice custom setPlan to match trimmed set count');
  vm.runInContext("state.ci.joints = {};", sandbox);
});


test('v1.9.1 Full Auto Frequency Pins: Pinned Lifts Stay Locked While Unlocked Lifts Stay AI Auto', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 45;
    U.sbdPrefs.fastSessions = true;
    U.sbdPrefs.autoExcluded = {};
    U.sbdPrefs.autoFreqLock = { bench: 3, deadlift: 0 };
    U.history = [];
    U.blockHistory = [];
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [], items: [] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [] },
      { id: 'd3', name: 'Day 3', sbdSlots: [], items: [] }
    ];
  })();`, sandbox);
  const af = vm.runInContext("computeAutoCompFreq(U)", sandbox);
  assert.strictEqual(af.freq.bench, 3, 'User-pinned Bench 3x must never be trimmed by fast-session clock cap');
  assert.strictEqual(af.freq.deadlift, 0, 'User-pinned Deadlift 0x must stay Off');
  assert.strictEqual(af.freq.squat, 1, 'Unlocked Squat stays AI-computed (1x on fastSessions)');
  assert.strictEqual(af.reasons.bench, 'Pinned');
  assert.strictEqual(af.reasons.deadlift, 'Off (Pinned)');
  // Resetting bench back to auto returns control to AI
  vm.runInContext("setAutoLiftFreq('bench', 'auto');", sandbox);
  assert.strictEqual(vm.runInContext("U.sbdPrefs.autoFreqLock.bench", sandbox), undefined);
  vm.runInContext("U.sbdPrefs.autoFreqLock = {}; U.sbdPrefs.autoExcluded = {}; U.sbdPrefs.fastSessions = false;", sandbox);
});

test('v1.9.1 Full Auto Accessory Rep/Range Choice: Auto Mechanics, Custom Single-Rep DDP & Clean Bump Note', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.fullAutoAccReps = 'auto';
    U.exConfig = { ex_q1: { loadType: 'plate' } };
  })();`, sandbox);
  // 1) Auto rep range adapts by exercise mechanics (Compound -> 6-10, Isolation -> 8-12, Calves/Core -> 10-15)
  assert.strictEqual(vm.runInContext("resolveAutoAccRepRange(findEx('ex_u1'), U)", sandbox), '6-10');
  assert.strictEqual(vm.runInContext("resolveAutoAccRepRange(findEx('ex_c1'), U)", sandbox), '8-12');
  assert.strictEqual(vm.runInContext("resolveAutoAccRepRange(findEx('ex_k1'), U)", sandbox), '10-15');

  // 2) User sets custom rep range '5-8' -> AI auto-pick honors '5-8'
  vm.runInContext("U.profile.fullAutoAccReps = '5-8'; U.history = []; state.ci.joints = {};", sandbox);
  const auto58 = vm.runInContext(`(() => {
    const d = { id: 'd_r', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_bp', topSingle: true, topReps: 1, topRpe: 7.5, sets: 2, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }], items: [] };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 60, false);
  })()`, sandbox);
  assert(auto58.kept.length >= 1 && auto58.kept[0].repRange === '5-8', `Expected AI-picked accessory repRange '5-8', got ${auto58.kept[0]?.repRange}`);

  // 3) Single-rep target ('6') bumps cleanly with '× 6' note & no double '++' on weighted BW accessories
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [{
      id: 'sr1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [{ weight: 100, reps: 6, effort: 1.0, targetRpe: 9.0 }] },
        { liftId: 'ex_c5', name: 'Weighted Dip (Accessory)', unit: 'kg', usesBW: true, effortType: 'RIR', sets: [{ weight: 20, reps: 6, effort: 1.0, targetRpe: 9.0 }] }
      ]
    }];
  })();`, sandbox);
  const singleRep = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(singleRep.rows[0].w, 102.5);
  assert.strictEqual(singleRep.rows[0].r, 6);
  assert(singleRep.ddpNote && singleRep.ddpNote.includes('× 6'), `Expected single-rep bump note, got ${singleRep.ddpNote}`);

  const bwDipAcc = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_c5', sets: 1, repRange: '6', effortType: 'RIR', effort: 1 }, findEx('ex_c5'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert(bwDipAcc.ddpNote && !bwDipAcc.ddpNote.includes('++'), `Must never print double '++' on weighted BW accessory: ${bwDipAcc.ddpNote}`);
  vm.runInContext("U.profile.fullAutoAccReps = 'auto';", sandbox);
});


test('v1.9.2 / v1.14 Separate Multi-Select Gear & Execution Tags: Dual Selection, Comp Raw Pref & Legacy Compat', () => {
  // 1) Separate Gear vs Execution maps per lift (untagged = Comp Raw)
  assert.deepStrictEqual(Array.from(vm.runInContext("allowedEquipTagsForLift('squat').map(x => x[0])", sandbox)), ['sleeveless', 'beltless']);
  assert.deepStrictEqual(Array.from(vm.runInContext("allowedEquipTagsForLift('deadlift').map(x => x[0])", sandbox)), ['beltless', 'straps']);
  assert.deepStrictEqual(Array.from(vm.runInContext("allowedEquipTagsForLift('bench').map(x => x[0])", sandbox)), []);
  assert.deepStrictEqual(Array.from(vm.runInContext("allowedExecTagsForLift('deadlift').map(x => x[0])", sandbox)), ['grind', 'tech', 'miss']);
  assert.deepStrictEqual(Array.from(vm.runInContext("allowedExecTagsForLift('muscleup').map(x => x[0])", sandbox)), ['tech', 'miss']);

  // 2) Multi-select Gear + Execution on live session (Sleeveless+Beltless on Squat, Beltless+Straps on Deadlift)
  vm.runInContext(`(() => {
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 90 },
      exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', spec: '1×1 @ RPE 8.0', warmW: 160, sets: [{ w: 160, r: 1, e: 8.5, dn: false, equipTags: [], equipTag: null, ctxTag: null }] },
        { liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, isComp: true, compKey: 'deadlift', etype: 'RPE', spec: '3×3 @ RPE 8.0', warmW: 190, sets: [{ w: 190, r: 3, e: 8.0, dn: false, equipTags: [], equipTag: null, ctxTag: null }] }
      ]
    };
    togSetEquip(0, 0, 'sleeveless');
    togSetEquip(0, 0, 'beltless');
    togSetCtx(0, 0, 'grind');
    togSetEquip(1, 0, 'beltless');
    togSetEquip(1, 0, 'straps');
    togSetCtx(1, 0, 'tech');
  })();`, sandbox);
  const sqSet = vm.runInContext("U.activeSession.exercises[0].sets[0]", sandbox);
  const dlSet = vm.runInContext("U.activeSession.exercises[1].sets[0]", sandbox);
  assert.deepStrictEqual(Array.from(sqSet.equipTags), ['sleeveless', 'beltless']);
  assert.strictEqual(sqSet.ctxTag, 'grind');
  assert.deepStrictEqual(Array.from(dlSet.equipTags), ['beltless', 'straps']);
  assert.strictEqual(dlSet.ctxTag, 'tech');
  // Turning off Execution preserves multi-select Gear
  vm.runInContext("togSetCtx(1, 0, 'tech');", sandbox);
  assert.deepStrictEqual(Array.from(vm.runInContext("U.activeSession.exercises[1].sets[0].equipTags", sandbox)), ['beltless', 'straps']);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets[0].ctxTag", sandbox), null);
  vm.runInContext("U.activeSession = null;", sandbox);

  // 3) Legacy backward compatibility: old 'sleeves' set cleanly normalizes to Comp Raw ('raw') & execTag === null
  assert.strictEqual(vm.runInContext("setEquipCtx({ ctxTag: 'sleeves' })", sandbox), 'raw');
  assert.strictEqual(vm.runInContext("getSetExecTag({ ctxTag: 'sleeves' })", sandbox), null);
  assert.strictEqual(vm.runInContext("setEquipCtx({ equipTag: 'straps', ctxTag: 'grind' })", sandbox), 'straps');
  assert.strictEqual(vm.runInContext("setEquipCtx({ equipTags: ['beltless', 'straps'], ctxTag: null })", sandbox), 'beltless+straps');
  assert.strictEqual(vm.runInContext("getSetExecTag({ equipTag: 'straps', ctxTag: 'grind' })", sandbox), 'grind');

  // 4) Deadlift Meet Attempt Projection prioritizes comp-legal Raw over heavier Straps pulls
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [
      { id: 'dl_str', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [
        { liftId: 'sbd_dl', isSbd: true, effortType: 'RPE', sets: [{ weight: 215, reps: 1, effort: 8.0, equipTag: 'straps', ctxTag: null }] }
      ] },
      { id: 'dl_raw', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [
        { liftId: 'sbd_dl', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }
      ] }
    ];
  })();`, sandbox);
  const dlProj = vm.runInContext("projectMeetAttempts('deadlift', U)", sandbox);
  assert.strictEqual(dlProj.ctx, 'raw', 'Deadlift meet attempt projection must prefer Raw over Straps when Raw logs exist');
  assert(dlProj.third <= 212.5, `Expected Raw DL 3rd ~205kg instead of strapped ~232.5kg, got ${dlProj.third}`);

  // 5) When ONLY Straps logs exist for Deadlift, projection falls back cleanly with ctx === 'straps'
  vm.runInContext("U.history = [U.history[0]];", sandbox);
  const dlStrProj = vm.runInContext("projectMeetAttempts('deadlift', U)", sandbox);
  assert.strictEqual(dlStrProj.ctx, 'straps');
  assert(dlStrProj.third >= 225, `Expected Straps-only DL 3rd ~232.5kg, got ${dlStrProj.third}`);
});


test('v1.10 Retroactive Session Summary: Works on Legacy Sessions & Generates Targeted Tips', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.timeCap = 60;
    // Older pre-v1.10 session (no targetRpe, no loggedAt, no durationSec) + newer session with PR & RPE drift
    U.history = [
      {
        id: 'new_s', date: new Date(now - 1*864e5).toISOString(), dayName: 'Day 2', blockTag: 'Block 1', unit: 'kg', bw: 74,
        durationSec: 4500, totalSets: 4,
        exercises: [
          { liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, effortType: 'RPE', sets: [
            { weight: 190, reps: 1, effort: 9.0, targetRpe: 7.5, e1rm: 200, loggedAt: now - 300000 },
            { weight: 165, reps: 3, effort: 8.0, targetRpe: 6.5, e1rm: 192.5, loggedAt: now - 230000 }
          ] },
          { liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, effortType: 'RIR', sets: [
            { weight: 50, reps: 10, effort: 1.0, e1rm: 68 }
          ] }
        ]
      },
      {
        id: 'old_s', date: new Date(now - 5*864e5).toISOString(), dayName: 'Day 1', blockTag: 'Block 1', unit: 'kg', bw: 74,
        totalSets: 2,
        exercises: [
          { liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, effortType: 'RPE', sets: [
            { weight: 180, reps: 1, effort: 8.5, e1rm: 192.5 }
          ] },
          { liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, effortType: 'RIR', sets: [
            { weight: 45, reps: 10, effort: 4.0, e1rm: 60 }
          ] }
        ]
      }
    ];
  })();`, sandbox);

  const oldSum = vm.runInContext("summarizeSession(U.history[1], U)", sandbox);
  assert.strictEqual(oldSum.totalSets, 2);
  assert.strictEqual(oldSum.durMin, null, 'Legacy session without durationSec stays null cleanly');
  assert(oldSum.tips.length >= 1, 'Legacy session must still receive at least 1 actionable suggestion');

  const newSum = vm.runInContext("summarizeSession(U.history[0], U)", sandbox);
  assert(newSum.prLifts.includes('Comp Deadlift'), 'Retroactive PR detection must flag Deadlift PR over prior session');
  assert(newSum.overCapMin >= 10, `Expected overCapMin >= 10, got ${newSum.overCapMin}`);
  assert(newSum.tips.some(t => t.includes('70s avg rest') || t.includes('RPE over target')), `Expected rest + RPE drift suggestion, got ${JSON.stringify(newSum.tips)}`);
  assert(newSum.tips.some(t => t.includes('cap')), `Expected time-cap suggestion, got ${JSON.stringify(newSum.tips)}`);
});

test('v1.10 Calendar-Free Rotation-Based Microcycles: Saturday Day 1 & 9-Day Stretched Weeks Group Cleanly', () => {
  vm.runInContext(`(() => {
    U.profile.weeklyDays = 3;
    U.profile.timeCap = 60;
    U.profile.trainMode = 'pl';
    // 5 sessions starting on a Saturday spanning 14 days (3 in Micro 1 over 9 days, 2 active in Micro 2)
    U.history = [
      { id: 'r5', date: '2026-11-28T10:00:00.000Z', dayName: 'Day 2', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5, exercises: [{ liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 95, reps: 1, effort: 8.0, e1rm: 102.5 }] }] },
      { id: 'r4', date: '2026-11-25T10:00:00.000Z', dayName: 'Day 1', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5, exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, e1rm: 180 }] }] },
      { id: 'r3', date: '2026-11-22T10:00:00.000Z', dayName: 'Day 3', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5, exercises: [{ liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, e1rm: 200 }] }] },
      { id: 'r2', date: '2026-11-18T10:00:00.000Z', dayName: 'Day 2', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5, exercises: [{ liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, reps: 1, effort: 8.0, e1rm: 100 }] }] },
      { id: 'r1', date: '2026-11-14T10:00:00.000Z', dayName: 'Day 1', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5, exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 1, effort: 8.0, e1rm: 172.5 }] }] }
    ];
  })();`, sandbox);

  const micros = vm.runInContext("buildMicrocycles(U)", sandbox);
  assert.strictEqual(micros.length, 2, `Expected 2 rotation-based microcycles for 5 sessions on 3d split, got ${micros.length}`);
  assert.strictEqual(micros[0].sessionCount, 3);
  assert.strictEqual(micros[0].complete, true);
  assert.strictEqual(micros[0].spanDays, 9, 'Micro 1 spans Nov 14 (Sat) -> Nov 22 (Sun) = 9 calendar days');
  assert.strictEqual(micros[1].sessionCount, 2);
  assert.strictEqual(micros[1].complete, false);
  assert(micros[1].tips[0].includes('2/3'), `Expected active rotation tip, got ${micros[1].tips[0]}`);
});

test('v1.10 Mesocycle & Macrocycle Rollups: Start-to-Peak Deltas, Time-to-Peak & Multi-Block Aggregation', () => {
  vm.runInContext(`(() => {
    U.profile.weeklyDays = 2;
    U.profile.trainMode = 'pl';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    const base = new Date('2026-09-01T10:00:00.000Z').getTime();
    // 2 explicit blocks (Block 1: Wk 1-3, Block 2: Wk 1-2) -> 10 sessions, 5 micros, 2 mesos, 1 macro
    const mk = (id, dayOff, blk, wk, sqW, bpW) => ({
      id, date: new Date(base + dayOff * 864e5).toISOString(), dayName: dayOff % 2 ? 'Day 2' : 'Day 1',
      blockTag: \`Block \${blk} · Wk \${wk}\`, blockNum: blk, unit: 'kg', bw: 74 + (blk - 1) * 1.0, totalSets: 6,
      readiness: { status: 'green', score: 90 },
      exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: sqW, reps: 1, effort: 8.0, targetRpe: 8.0, e1rm: roundLoad(sqW / 0.922, 'kg') }] },
        { liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, effortType: 'RPE', sets: [{ weight: bpW, reps: 1, effort: 8.0, targetRpe: 8.0, e1rm: roundLoad(bpW / 0.922, 'kg') }] }
      ]
    });
    U.history = [
      mk('m10', 42, 2, 2, 175, 100), mk('m9', 38, 2, 2, 172.5, 100),
      mk('m8', 34, 2, 1, 170, 100),  mk('m7', 30, 2, 1, 167.5, 100),
      mk('m6', 24, 1, 3, 167.5, 100), mk('m5', 20, 1, 3, 165, 100),
      mk('m4', 14, 1, 2, 162.5, 100), mk('m3', 10, 1, 2, 160, 100),
      mk('m2', 4,  1, 1, 155, 100),   mk('m1', 0,  1, 1, 155, 100)
    ];
  })();`, sandbox);

  const mesos = vm.runInContext("buildMesocycles(U)", sandbox);
  assert.strictEqual(mesos.length, 2, `Expected 2 explicit blocks, got ${mesos.length}`);
  assert.strictEqual(mesos[0].label, 'Block 1');
  assert.strictEqual(mesos[0].microCount, 3);
  const sqMeso1 = Array.from(mesos[0].liftDeltas).find(l => l.key === 'squat');
  assert(sqMeso1 && sqMeso1.gainPct > 5 && sqMeso1.peakMicro === 3, `Expected Squat Block 1 gain >5% peaking Micro 3, got ${JSON.stringify(sqMeso1)}`);

  const macros = vm.runInContext("buildMacrocycles(U)", sandbox);
  assert.strictEqual(macros.length, 1);
  assert.strictEqual(macros[0].mesoCount, 2);
  assert.strictEqual(macros[0].sessionCount, 10);
  const sqMac = Array.from(macros[0].liftDeltas).find(l => l.key === 'squat');
  const bpMac = Array.from(macros[0].liftDeltas).find(l => l.key === 'bench');
  assert(sqMac && sqMac.gainPct > 10 && bpMac && bpMac.gainPct === 0, 'Macro must track full season Squat gain vs flat Bench');
  assert(macros[0].tips.some(t => t.includes('Bench')), `Expected macro suggestion highlighting lagging Bench, got ${JSON.stringify(macros[0].tips)}`);
  // Smoke-test Cycle Review card HTML rendering across all 3 tabs
  ['micro', 'meso', 'macro'].forEach(tab => {
    vm.runInContext(`state.revTab = '${tab}';`, sandbox);
    const htmlOut = vm.runInContext("renderCycleReviewInner()", sandbox);
    assert(htmlOut.includes('Suggestions to Improve'), `Expected Cycle Review HTML for ${tab} tab`);
  });
});


test('v1.11 Comp Lift Variations & Last-Resort AI Gate (Polarized First) + Auto-Arrange Button Removed', () => {
  // 1) Auto-Arrange button is removed from Program UI while internal gap helper remains intact
  assert(!html.includes('onclick="openAutoArrangeM()"'), 'Auto-Arrange button should be removed from UI');

  // 2) New SBD & MPDS variations exist with proper compKey/usesBW/isBallistic and are excluded from main-lift tonnage
  ['sbd_tsq', 'sbd_pinsq', 'sbd_spoto', 'sbd_larsen', 'sbd_tbp', 'sbd_defdl', 'sbd_blkdl', 'sbd_tdl', 'sl_hmu', 'sl_tpu', 'sl_chin', 'sl_tdip', 'sl_rdip'].forEach(id => {
    const ex = vm.runInContext(`findEx('${id}')`, sandbox);
    assert(ex && ex.isComp && ex.compKey, `Expected variation ${id} to be registered as comp variation`);
    assert.strictEqual(vm.runInContext(`isMainCompLift('${id}')`, sandbox), false, `Variation ${id} must not pollute main-lift-only tonnage`);
  });
  assert.strictEqual(vm.runInContext("findEx('sl_hmu').isBallistic && findEx('sl_hmu').usesBW", sandbox), true);
  assert.strictEqual(vm.runInContext("findEx('sl_tpu').usesBW", sandbox), true);

  // 3) Standard 22-day plateau with 0 stalled blocks stays on Main Lift (Polarized + Hypertrophy stays king)
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    U.sbdPrefs.fastSessions = false;
    U.history = [
      { id: 'pl4', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'pl3', date: new Date(now - 9*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'pl2', date: new Date(now - 16*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'pl1', date: new Date(now - 24*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] }
    ];
  })();`, sandbox);
  const earlyPlat = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(earlyPlat.liftId, 'sbd_bp', '22-day plateau without exhausted approaches must NOT swap off Comp Bench');

  // 4) True last-resort stall (completed stalled block in Strategy Memory) deploys variation, and rotates to Spoto if already on Pause Bench
  vm.runInContext(`(() => {
    U.blockHistory = [{
      blockNum: 1, weeks: 4, mode: 'pl', method: 'polarized', coachStyle: 'full',
      lifts: { bench: { freq: 2, method: 'polarized', progStyle: 'straight', topAnchor: 'fresh_1', usedVariation: false, startSys: 100, peakSys: 100, gainPct: 0, gainPctPerWeek: 0, peakWeek: 4, avgRpeDrift: 0, missCount: 0, techCount: 0, jointFlareCount: 0, avgReady: 90, exposures: 6, score: 0, qualifying: true } }
    }];
  })();`, sandbox);
  const lastResortMain = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(lastResortMain.liftId, 'sbd_bp', 'Last-resort variation suggestion is opt-in (keeps Comp Bench until accepted)');
  assert.strictEqual(lastResortMain.suggestedVar.liftId, 'sbd_pbp', 'Suggests Pause Bench for last-resort stall');
  const lastResortAccepted = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, { slotIdx: 0, occIdx: 0, totalFreq: 1, hasPriorHeavy: false, acceptVarId: 'sbd_pbp' })", sandbox);
  assert.strictEqual(lastResortAccepted.liftId, 'sbd_pbp');
  assert.strictEqual(lastResortAccepted.coachRule, 'plateau_var');
  const lastResortNext = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_pbp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(lastResortNext.suggestedVar.liftId, 'sbd_spoto', 'Last-resort stall while already on Pause Bench suggests Spoto Press');
  vm.runInContext("U.blockHistory = [];", sandbox);
});


test('v1.12 Technical Breakdown Sub-Tags: Targeted AI Variation Selection, Live Toggle & Retroactive Edit/Summary', () => {
  // 1) Breakdown fault maps exist for all 6 comp lifts and target exact variations
  assert.strictEqual(vm.runInContext("pickCompVariation('deadlift', 'sbd_dl', 'tech', 'floor')", sandbox), 'sbd_defdl');
  assert.strictEqual(vm.runInContext("pickCompVariation('deadlift', 'sbd_dl', 'tech', 'lockout')", sandbox), 'sbd_blkdl');
  assert.strictEqual(vm.runInContext("pickCompVariation('bench', 'sbd_bp', 'tech', 'lockout')", sandbox), 'ex_cgb');
  assert.strictEqual(vm.runInContext("pickCompVariation('bench', 'sbd_bp', 'tech', 'chest')", sandbox), 'sbd_spoto');
  assert.strictEqual(vm.runInContext("pickCompVariation('squat', 'sbd_sq', 'tech', 'descent')", sandbox), 'sbd_tsq');
  assert.strictEqual(vm.runInContext("pickCompVariation('muscleup', 'sl_mu', 'tech', 'transition')", sandbox), 'sl_hmu');
  // Fallback when no sub-tag selected stays safe Pause / High-Pull default
  assert.strictEqual(vm.runInContext("pickCompVariation('deadlift', 'sbd_dl', 'tech', null)", sandbox), 'sbd_pdl');

  // 2) Live toggling: fault attaches to Tech/Miss and auto-clears when Tech/Miss is turned off or changed to Grind
  vm.runInContext(`(() => {
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 90 },
      exercises: [{ liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, isComp: true, compKey: 'deadlift', etype: 'RPE', spec: '1×1 @ RPE 8.0', warmW: 190, sets: [{ w: 190, r: 1, e: 8.5, dn: false, equipTag: 'raw', ctxTag: null, techFault: null }] }]
    };
    togSetCtx(0, 0, 'tech');
    togSetFault(0, 0, 'floor');
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].techFault", sandbox), 'floor');
  vm.runInContext("togSetCtx(0, 0, 'grind');", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].techFault", sandbox), null, 'Switching to Grind must clear techFault');
  vm.runInContext("U.activeSession = null;", sandbox);

  // 3) Repeated Off Floor tech slips on Deadlift -> Full Auto deploys Deficit Deadlift & Session Summary names it
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    U.history = [
      { id: 'f2', date: new Date(now - 2*864e5).toISOString(), dayName: 'Day 2', blockTag: 'Block 1', bw: 74, unit: 'kg', totalSets: 2, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', name: 'Comp Deadlift', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, planW: 185, reps: 2, effort: 7.5, targetRpe: 7.5, ctxTag: 'tech', techFault: 'floor', e1rm: 205 }] }] },
      { id: 'f1', date: new Date(now - 6*864e5).toISOString(), dayName: 'Day 1', blockTag: 'Block 1', bw: 74, unit: 'kg', totalSets: 2, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', name: 'Comp Deadlift', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, planW: 185, reps: 2, effort: 7.5, targetRpe: 7.5, ctxTag: 'tech', techFault: 'floor', e1rm: 205 }] }] }
    ];
  })();`, sandbox);
  const dlTel = vm.runInContext("analyzeLiftHistory('deadlift', U)", sandbox);
  assert.strictEqual(dlTel.dominantFault, 'floor');
  const dlSlot = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(dlSlot.liftId, 'sbd_dl', 'Full Auto keeps Comp Deadlift by default until user opts in');
  assert.strictEqual(dlSlot.suggestedVar.liftId, 'sbd_defdl', `Expected optional Deficit Deadlift suggestion for Off Floor slips, got ${dlSlot.suggestedVar?.liftId}`);
  assert(dlSlot.coachNote && dlSlot.coachNote.includes('Off Floor'), `Expected Off Floor in coachNote, got ${dlSlot.coachNote}`);
  const sSum = vm.runInContext("summarizeSession(U.history[0], U)", sandbox);
  assert(sSum.tips.some(t => t.includes('Off Floor') && t.includes('Deficit Deadlift')), `Expected targeted fault tip, got ${JSON.stringify(sSum.tips)}`);
  assert(vm.runInContext("setTagBadgesHTML({ equipTag: 'raw', ctxTag: 'tech', techFault: 'floor' }, 'deadlift')", sandbox).includes('Tech · Off Floor'));
});

test('v1.12 AI Curated Accessories Audit Fixes: Round-Robin Multi-Lift Balance, Meet-Taper Guard & Pinned 1-Set Protection', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.fullAutoAccReps = 'auto';
    U.profile.timeCap = 60;
    U.profile.compDate = null;
    U.sbdPrefs.volPref = 'Moderate';
    U.sbdPrefs.fastSessions = false;
    U.history = [];
    state.ci.joints = {};
    state.keepAccToday = false;
  })();`, sandbox);

  // 1) Empty Squat + Bench day auto-pick must round-robin across BOTH lifts (not 3 Squat accessories & 0 Bench)
  const rrEmpty = vm.runInContext(`(() => {
    const d = {
      id: 'd_rr', name: 'Day 1',
      sbdSlots: [
        { liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 7.5, sets: 2, reps: '3', mode: 'RPE', val: 5.5, rest: 120 },
        { liftId: 'sbd_bp', topSingle: true, topReps: 1, topRpe: 7.5, sets: 2, reps: '3', mode: 'RPE', val: 5.5, rest: 120 }
      ],
      items: []
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 65, false);
  })()`, sandbox);
  const rrMuscles = Array.from(rrEmpty.kept).map(it => vm.runInContext(`findEx('${it.liftId}').muscle`, sandbox));
  assert(rrMuscles.includes('Quads') && rrMuscles.includes('Chest'), `Expected round-robin Squat+Bench picks to cover both Quads & Chest, got ${JSON.stringify(rrMuscles)}`);

  // 2) Meet-week High-EIMD taper must NOT trigger empty-day auto-pick re-injection
  vm.runInContext(`(() => {
    const in5d = new Date(Date.now() + 5*864e5).toISOString().slice(0, 10);
    U.profile.compDate = in5d;
    state.includeTaperAcc = false;
  })();`, sandbox);
  const taperRes = vm.runInContext(`(() => {
    const d = {
      id: 'd_tp', name: 'Day 1',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 7.0, sets: 1, reps: '2', mode: 'RPE', val: 5.0, rest: 120 }],
      items: [{ liftId: 'ex_c1', sets: 2, repRange: '8-12', effortType: 'RIR', effort: 1 }]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 60, false);
  })()`, sandbox);
  assert.strictEqual(taperRes.autoAdded, false, 'Meet taper removing High-EIMD accessories must NEVER trigger auto-add re-injection');
  assert.strictEqual(taperRes.kept.length, 0);
  vm.runInContext("U.profile.compDate = null;", sandbox);

  // 3) Pinned 1-set accessory stays protected even when remaining time budget is very tight
  const pinRes = vm.runInContext(`(() => {
    const d = {
      id: 'd_pin', name: 'Day 1',
      sbdSlots: [
        { liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 },
        { liftId: 'sbd_bp', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }
      ],
      items: [
        { liftId: 'ex_k3', sets: 1, repRange: '10-15', effortType: 'RIR', effort: 1, pinned: true },
        { liftId: 'ex_b1', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false }
      ]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 35, false);
  })()`, sandbox);
  assert(Array.from(pinRes.kept).some(x => x.liftId === 'ex_k3'), 'Pinned 1-set accessory must stay protected even under extreme time crunch');
});


test('v1.13 Noise-Filtered, Gear-Aware Anchor: Discounts Sluggish Amber/Grind Days, Isolates Raw vs Straps & Preserves Clean PRs', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.sbdBaselines.squat = 160;
    U.sbdBaselines.deadlift = 180;
    U.sbdBaselines.updatedAt = { squat: now - 30*864e5, deadlift: now - 30*864e5 };
    // 1) Squat: Two clean Green 200kg e1RM sessions followed by one sluggish Amber Grind day (~172.5kg e1RM)
    //    Anchor must discount the noisy Amber day and stay >= 190kg (max ~3% floor -> >= 192.5kg)!
    U.history = [
      { id: 'sq3', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'amber', score: 62 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: 'grind' }] }] },
      { id: 'sq2', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }] },
      { id: 'sq1', date: new Date(now - 10*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }] }
    ];
  })();`, sandbox);
  const sqAnc = vm.runInContext("lastSessionCompE1RM('squat', U)", sandbox);
  assert.strictEqual(sqAnc.filtered, true, 'Amber Grind dip must be noise-filtered');
  assert(sqAnc.val >= 192.5 && sqAnc.val <= 200, `Expected noise-filtered Squat anchor >=192.5kg (not crashed to 172.5kg), got ${sqAnc.val}`);

  // 2) Clean Green PR immediately updates anchor with zero lag
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift({
      id: 'sq4', date: new Date(now - 1000).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 95 },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 192.5, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }]
    });
  })();`, sandbox);
  const sqPr = vm.runInContext("lastSessionCompE1RM('squat', U)", sandbox);
  assert.strictEqual(sqPr.filtered, false, 'Clean Green PR must update immediately without lag');
  assert(sqPr.val >= 207.5, `Expected fresh PR anchor ~210kg, got ${sqPr.val}`);

  // 3) Deadlift gear isolation: Recent Straps 215kg must NOT inflate Raw 190kg anchor
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [
      { id: 'dl2', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 215, reps: 1, effort: 8.0, equipTag: 'straps', ctxTag: null }] }] },
      { id: 'dl1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }] }
    ];
  })();`, sandbox);
  const dlAnc = vm.runInContext("lastSessionCompE1RM('deadlift', U)", sandbox);
  assert.strictEqual(dlAnc.equipCtx, 'raw', 'Deadlift anchor must prioritize Raw over Straps');
  assert(dlAnc.val <= 210, `Expected Raw DL anchor ~205kg (not strapped ~232.5kg), got ${dlAnc.val}`);
});

test('v1.13 Passive RPE-Bias Calibration: Cold-Start Guard, Optimist Ceiling Cap (−0.5) & Sandbagger Nudge (+0.5)', () => {
  // 1) Optimist: 4 exposures tagging Grind at RPE 7.5 -> learns -0.5 RPE ceiling
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.sbdPrefs.fastSessions = false;
    U.blockHistory = [];
    const mkOpt = (id, d, w) => ({
      id, date: new Date(now - d*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: w, planW: w, reps: 1, effort: 7.5, targetRpe: 7.5, ctxTag: 'grind' }] }]
    });
    U.history = [mkOpt('o4', 2, 95), mkOpt('o3', 6, 94), mkOpt('o2', 10, 93), mkOpt('o1', 14, 92)];
  })();`, sandbox);
  const optBias = vm.runInContext("computeLiftRpeBias('bench', U)", sandbox);
  assert.strictEqual(optBias.ready, true);
  assert.strictEqual(optBias.type, 'optimist');
  assert.strictEqual(optBias.rpeShift, -0.5);

  // 2) Sandbagger: 4 clean exposures rating Set 1 high (RPE 8.5) then Set 2 easier at same weight (RPE 8.0) -> learns +0.5 RPE nudge
  vm.runInContext(`(() => {
    const now = Date.now();
    const mkSand = (id, d) => ({
      id, date: new Date(now - d*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [
        { weight: 155, planW: 155, reps: 3, effort: 8.5, targetRpe: 8.0, top: false, ctxTag: null },
        { weight: 155, planW: 155, reps: 3, effort: 8.0, targetRpe: 8.0, top: false, ctxTag: null }
      ] }]
    });
    U.history = [mkSand('s4', 2), mkSand('s3', 6), mkSand('s2', 10), mkSand('s1', 14)];
  })();`, sandbox);
  const sandBias = vm.runInContext("computeLiftRpeBias('squat', U)", sandbox);
  assert.strictEqual(sandBias.ready, true);
  assert.strictEqual(sandBias.type, 'sandbagger');
  assert.strictEqual(sandBias.rpeShift, 0.5);
  const nudgedSq = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(nudgedSq.topRpe, 8.0, 'Sandbagger RPE bias must nudge 7.5 top single up to 8.0 on Green day');
  assert.strictEqual(nudgedSq.coachRule, 'rpe_bias');
});

test('v1.13 Short-Loop Self-Correction: Grades Failed Intervention & Rotates Away Instead of Looping', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.sbdPrefs.fastSessions = false;
    U.blockHistory = [];
    // 2 consecutive Cluster sessions where intra-session drop STILL stayed >= 5% -> Cluster graded 'stalled' & enters cooldown
    U.history = [
      { id: 'c2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, coachRule: 'cluster', effortType: 'RPE', sets: [
          { weight: 180, planW: 180, reps: 3, effort: 6.5, targetRpe: 6.5, cluster: true },
          { weight: 180, planW: 180, reps: 3, effort: 8.5, targetRpe: 6.5, cluster: true }
        ] }] },
      { id: 'c1', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, coachRule: 'cluster', effortType: 'RPE', sets: [
          { weight: 180, planW: 180, reps: 3, effort: 6.5, targetRpe: 6.5, cluster: true },
          { weight: 180, planW: 180, reps: 3, effort: 8.5, targetRpe: 6.5, cluster: true }
        ] }] }
    ];
  })();`, sandbox);
  const dlTel = vm.runInContext("analyzeLiftHistory('deadlift', U)", sandbox);
  assert(Array.from(dlTel.cooldownRules).includes('cluster'), `Expected failed cluster intervention in cooldownRules, got ${JSON.stringify(dlTel.cooldownRules)}`);
  assert.strictEqual(dlTel.ruleGrade.status, 'stalled');
  const nextDl = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.notStrictEqual(nextDl.progStyle, 'cluster', 'Self-correction must stop repeating failed Cluster intervention');
  assert.strictEqual(nextDl.progStyle, 'ascending', 'Must rotate cleanly to Polarized Ascending as next hypothesis');
});

test('v1.13 Mid-Session Cross-Lift Ripple: Eases Next Comp Lift on Miss, Protects 1-Set Accessories & Prevents Double-Penalty', () => {
  // 1) Comp Miss on Squat ripples to ease unstarted Deadlift (-2.5% / -0.5 RPE), never double-penalizes on Set 2
  vm.runInContext(`(() => {
    U.profile.coachStyle = 'full';
    U.profile.autoRegLoad = false;
    U.profile.timeCap = 60;
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, started: new Date(Date.now() - 20*60000).toISOString(),
      readiness: { status: 'green', score: 92, ci: { time: 60 } },
      exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', crossAdj: false, sets: [
          { w: 175, planW: 175, r: 1, planR: 1, e: 10.0, planE: 8.0, dn: true, top: true, ctxTag: 'miss' },
          { w: 150, planW: 150, r: 3, planR: 3, e: 9.0, planE: 6.0, dn: true, top: false, ctxTag: 'miss' }
        ] },
        { liftId: 'sbd_dl', name: 'Comp Deadlift', isSbd: true, isComp: true, compKey: 'deadlift', etype: 'RPE', crossAdj: false, sets: [
          { w: 200, planW: 200, r: 1, planR: 1, e: 8.0, planE: 8.0, dn: false, top: true, custom: false }
        ] }
      ]
    };
    evaluateMidSessionRipple(0, 0);
  })();`, sandbox);
  const cr1 = vm.runInContext("U.activeSession.crossRipple", sandbox);
  assert(cr1 && cr1.kind === 'comp_ease' && cr1.targetEi === 1, 'Squat Miss must queue ease suggestion for unstarted Deadlift');
  vm.runInContext("applyCrossRipple();", sandbox);
  const dlAfter = vm.runInContext("U.activeSession.exercises[1]", sandbox);
  assert.strictEqual(dlAfter.sets[0].w, 195, 'Deadlift 200kg eased -2.5% -> 195kg');
  assert.strictEqual(dlAfter.sets[0].e, 7.5, 'Deadlift RPE 8.0 eased -0.5 -> 7.5');
  assert.strictEqual(dlAfter.crossAdj, true);
  // Triggering again on Squat Set 2 must NOT stack a second penalty onto Deadlift!
  const cr2 = vm.runInContext("evaluateMidSessionRipple(0, 1)", sandbox);
  assert.strictEqual(cr2, null, 'Double-penalty prevention must block repeated ripple from same source/target');
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets[0].w", sandbox), 195);

  // 2) Time-cap overrun trims multi-set unpinned accessory, NEVER touches 1-set accessories or pinned lifts
  vm.runInContext(`(() => {
    U.profile.timeCap = 45;
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, started: new Date(Date.now() - 46*60000).toISOString(),
      readiness: { status: 'green', score: 92, ci: { time: 45 } },
      exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', sets: [{ w: 150, r: 3, e: 6.5, dn: true }] },
        { liftId: 'ex_k1', name: 'Standing Calf Raise', isSbd: false, isComp: false, muscle: 'Calves/Core', pinned: false, crossAdj: false, etype: 'RIR', sets: [{ w: 60, r: 12, e: 1, dn: false }] },
        { liftId: 'ex_b1', name: 'Recline DB Curl', isSbd: false, isComp: false, muscle: 'Biceps', pinned: true, crossAdj: false, etype: 'RIR', sets: [{ w: 14, r: 10, e: 1, dn: false }, { w: 14, r: 10, e: 1, dn: false }] },
        { liftId: 'ex_h3', name: 'Seated Leg Curl', isSbd: false, isComp: false, muscle: 'Hamstrings', pinned: false, crossAdj: false, etype: 'RIR', sets: [{ w: 50, r: 10, e: 1, dn: false }, { w: 50, r: 10, e: 1, dn: false }, { w: 50, r: 10, e: 1, dn: false }] }
      ]
    };
    evaluateMidSessionRipple(0, 0);
  })();`, sandbox);
  const crTime = vm.runInContext("U.activeSession.crossRipple", sandbox);
  assert(crTime && crTime.kind === 'time_trim' && crTime.targetEi === 3, `Expected time-trim to skip 1-set Calves & pinned Biceps and target multi-set Leg Curl (idx 3), got ${JSON.stringify(crTime)}`);
  vm.runInContext("applyCrossRipple();", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets.length", sandbox), 1, '1-set accessory must remain untouched');
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[3].sets.length", sandbox), 2, 'Multi-set accessory trimmed 3 -> 2 sets');
  vm.runInContext("U.activeSession = null; U.profile.timeCap = 60;", sandbox);
});

test('v1.13 Relative Accessory Interference & Coach Reasoning Modal: Respects 1-Set Lifters, Flags Chronic Fatigue', () => {
  // 1) Low-volume 1-set x 3d lifter (3 direct Quad sets/wk) is NEVER falsely flagged as under-stimulated or interfering
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.sbdPrefs.volPref = 'Low';
    U.history = [];
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq' }], items: [{ liftId: 'ex_q4', sets: 1 }] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [{ liftId: 'ex_q4', sets: 1 }] },
      { id: 'd3', name: 'Day 3', sbdSlots: [], items: [{ liftId: 'ex_q4', sets: 1 }] }
    ];
  })();`, sandbox);
  const lowVolCtx = vm.runInContext("analyzeLiftAccessoryContext('squat', U)", sandbox);
  assert.strictEqual(lowVolCtx.weeklyAccDirectSets, 3);
  assert.strictEqual(lowVolCtx.chronicInterference, false);
  assert.strictEqual(lowVolCtx.zeroAccessorySupport, false);

  // 2) High multi-set accessory load (8 Quad sets/wk) + fatigued Quads (<75%) flags chronicInterference sternly
  vm.runInContext(`(() => {
    const now = Date.now();
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq' }], items: [{ liftId: 'ex_q1', sets: 4 }, { liftId: 'ex_q4', sets: 4 }] }
    ];
    U.history = [{
      id: 'qf1', date: new Date(now - 6*36e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 90 },
      exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', muscle: 'Quads', eimdTier: 'High', effortType: 'RIR', sets: [
        { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }, { weight: 120, reps: 8, effort: 0 }
      ] }]
    }];
  })();`, sandbox);
  const intCtx = vm.runInContext("analyzeLiftAccessoryContext('squat', U)", sandbox);
  assert.strictEqual(intCtx.chronicInterference, true, '8 weekly Quad acc sets + fatigued Quads must flag chronicInterference');
  // Smoke-test Coach Reasoning modal HTML output
  const reasonHtml = vm.runInContext("buildCoachReasonHTML('squat', 'Stern · Quads fatigued', 'acc_interfere')", sandbox);
  assert(reasonHtml.includes('Working 1RM Anchor') && reasonHtml.includes('RPE Calibration') && reasonHtml.includes('Short-Loop Scorecard'), 'Coach Reasoning modal must render all 4 diagnostic sections');
  assert(reasonHtml.includes('Stern:'), 'Coach Reasoning modal must surface stern accessory interference alert');
});


test('v1.13 Optional Accessory Auto-Tuning (Readiness): Guided Toggle, 1-Set Protection & Keep-Mine Override', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'guided';
    U.profile.autoTuneAcc = false;
    U.exConfig = { ex_q1: { loadType: 'plate' } };
    U.history = [{
      id: 'at1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1.0, targetRpe: 9.0 }] }]
    }];
  })();`, sandbox);

  // 1) Auto-Tune OFF in Guided -> Red readiness holds load & keeps original 1.0 RIR
  assert.strictEqual(vm.runInContext("isAccAutoTuneOn(U, false, false)", sandbox), false);
  const offRes = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'red', score: 40 }, 74, U, false)", sandbox);
  assert.strictEqual(offRes.rows[0].w, 100);
  assert.strictEqual(offRes.rows[0].e, 1);

  // 2) Auto-Tune ON in Guided -> 1-set accessory stays 1 set, eases +1.0 RIR (1 -> 2) & -5% load (100 -> 95) on Red
  vm.runInContext("U.profile.autoTuneAcc = true;", sandbox);
  assert.strictEqual(vm.runInContext("isAccAutoTuneOn(U, false, false)", sandbox), true);
  assert.strictEqual(vm.runInContext("isAccAutoTuneOn(U, false, true)", sandbox), false, 'Keep Mine override must disable Auto-Tune for today');
  const onRed = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'red', score: 40 }, 74, U, true)", sandbox);
  assert.strictEqual(onRed.rows.length, 1, '1-set accessory must never be dropped');
  assert.strictEqual(onRed.rows[0].w, 95, 'Red readiness Auto-Tune must ease 100kg -5% -> 95kg');
  assert.strictEqual(onRed.rows[0].e, 2, 'Red readiness Auto-Tune must ease 1 RIR -> 2 RIR');
  assert(onRed.ddpNote && onRed.ddpNote.includes('Auto-Tune'), `Expected Auto-Tune note, got ${onRed.ddpNote}`);

  // 3) Guided evaluateAutoAccessories trims multi-set unpinned (3 -> 2) on Red, NEVER drops 1-set or pinned lifts
  const guidedTrim = vm.runInContext(`(() => {
    const d = {
      id: 'd_gt', name: 'Day 1', sbdSlots: [],
      items: [
        { liftId: 'ex_c1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false },
        { liftId: 'ex_h3', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false },
        { liftId: 'ex_b1', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: true }
      ]
    };
    return evaluateAutoAccessories(d, [], { status: 'red', score: 40, cappedPatterns: new Set() }, false, U, false, 60, false);
  })()`, sandbox);
  assert.strictEqual(guidedTrim.tuned, true);
  assert.strictEqual(guidedTrim.kept.length, 3, 'Guided Auto-Tune must never cut user exercises');
  assert.strictEqual(guidedTrim.kept[0].sets, 1, '1-set accessory stays 1 set');
  assert.strictEqual(guidedTrim.kept[1].sets, 2, 'Unpinned 3-set accessory trimmed 3 -> 2 on Red');
  assert.strictEqual(guidedTrim.kept[2].sets, 3, 'Pinned 3-set accessory protected');
  vm.runInContext("U.profile.autoTuneAcc = false;", sandbox);
});

test('v1.13 Mid-Session Main-Lift Disruption -> Synergistic Accessory Ripple & Multi-Target Undo', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.profile.autoTuneAcc = true;
    U.profile.autoRegLoad = false;
    U.exConfig = { ex_c1: { loadType: 'pin', pinUnit: 'kg', pinStep: 5 }, tri_pd_bar: { loadType: 'pin', pinUnit: 'kg', pinStep: 5 } };
    state.keepAccToday = false;
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, started: new Date(Date.now() - 15*60000).toISOString(),
      readiness: { status: 'green', score: 92, ci: { time: 60 } },
      exercises: [
        { liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, isComp: true, compKey: 'bench', muscle: 'Chest', etype: 'RPE', crossAdj: false, sets: [
          { w: 100, planW: 100, r: 1, planR: 1, e: 10.0, planE: 8.0, dn: true, top: true, ctxTag: 'miss' }
        ] },
        { liftId: 'ex_c1', name: 'Elbow-Padded Pec Deck', isSbd: false, isComp: false, muscle: 'Chest', unit: 'kg', pinned: false, crossAdj: false, etype: 'RIR', sets: [
          { w: 100, planW: 100, r: 10, planR: 10, e: 1.0, planE: 1.0, dn: false, custom: false }
        ] },
        { liftId: 'tri_pd_bar', name: 'Cable Tricep Pushdown', isSbd: false, isComp: false, muscle: 'Triceps', unit: 'kg', pinned: false, crossAdj: false, etype: 'RIR', sets: [
          { w: 50, planW: 50, r: 10, planR: 10, e: 1.0, planE: 1.0, dn: false, custom: false },
          { w: 50, planW: 50, r: 10, planR: 10, e: 1.0, planE: 1.0, dn: false, custom: false },
          { w: 50, planW: 50, r: 10, planR: 10, e: 1.0, planE: 1.0, dn: false, custom: false }
        ] },
        { liftId: 'ex_k1', name: 'Standing Calf Raise', isSbd: false, isComp: false, muscle: 'Calves/Core', unit: 'kg', pinned: false, crossAdj: false, etype: 'RIR', sets: [
          { w: 60, planW: 60, r: 12, planR: 12, e: 1.0, planE: 1.0, dn: false, custom: false }
        ] }
      ]
    };
    evaluateMidSessionRipple(0, 0);
  })();`, sandbox);

  const cr = vm.runInContext("U.activeSession.crossRipple", sandbox);
  assert(cr && cr.kind === 'acc_ease', `Expected acc_ease ripple after Bench Miss, got ${JSON.stringify(cr)}`);
  assert.deepStrictEqual(Array.from(cr.targetEis), [1, 2], 'Must target Chest & Triceps accessories and skip unrelated Calves');

  vm.runInContext("applyCrossRipple();", sandbox);
  // 1-set Pec Deck stays 1 set, eased +1 RIR (1 -> 2) & -5% (100 -> 95)
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets.length", sandbox), 1);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets[0].w", sandbox), 95);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets[0].e", sandbox), 2);
  // 3-set Tricep Pushdown trimmed 3 -> 2 sets & +0.5 RIR (1 -> 1.5)
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[2].sets.length", sandbox), 2);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[2].sets[0].e", sandbox), 1.5);
  // Unrelated Calves untouched
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[3].sets[0].w", sandbox), 60);

  // 1-tap Undo restores both Pec Deck and Tricep Pushdown cleanly
  vm.runInContext("undoCrossRipple();", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].sets[0].w", sandbox), 100);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[2].sets.length", sandbox), 3);
  vm.runInContext("U.activeSession = null; U.profile.autoTuneAcc = false;", sandbox);
});

test('v1.13 Bad-Circumstance Progress Shield: Protects Strategy Memory, Plateau Detection & Cycle Reviews', () => {
  // 1) Auto-detection on Red readiness / short sleep / joint flare + manual override
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ readiness: { status: 'red', score: 42 } }).shielded", sandbox), true);
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ readiness: { status: 'green', score: 85, ci: { sleep: 4.5 } } }).shielded", sandbox), true);
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ readiness: { status: 'green', score: 92, ci: { sleep: 7.5 } } }).shielded", sandbox), false);
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ badContext: true, readiness: { status: 'green', score: 90 } }).shielded", sandbox), true);
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ badContext: false, readiness: { status: 'red', score: 40 } }).shielded", sandbox), false);

  // 2) Strategy Memory shields rough life block (avgReady < 72 -> badContext: true, qualifying: false)
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    U.history = [];
    const bsRough = {
      weekNum: 4, startBaselines: { squat: 180, bench: 100, deadlift: 200 },
      peakWeekByLift: { squat: 4 }, peakSysByLift: { squat: 175 },
      liftTools: { squat: { exposures: 6, progCounts: { polarized: 6 }, topCounts: { fresh_1: 6 }, varUses: 0, rpeDriftSum: 3.0, rpeDriftN: 6, missCount: 1, techCount: 0, readySum: 360, readyN: 6 } }
    };
    archiveCompletedBlock(1, bsRough, U);
  })();`, sandbox);
  const smRough = vm.runInContext("getLiftStrategySummary('squat', U)", sandbox);
  assert.strictEqual(smRough.history[0].badContext, true);
  assert.strictEqual(smRough.history[0].qualifying, false, 'Bad-circumstance block must NOT qualify or penalize Strategy Memory');
  assert.strictEqual(smRough.consecStalls, 0, 'Bad-circumstance block must NEVER increment consecStalls');

  // 3) Cycle Reviews shield rough sessions from distorting clean progress deltas & surface calm recovery tip
  vm.runInContext(`(() => {
    U.profile.weeklyDays = 2;
    U.profile.trainMode = 'pl';
    const base = new Date('2026-10-01T10:00:00.000Z').getTime();
    const mk = (id, dayOff, sqW, status, score, sleep) => ({
      id, date: new Date(base + dayOff * 864e5).toISOString(), dayName: dayOff % 2 ? 'Day 2' : 'Day 1',
      blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 5,
      readiness: { status, score, ci: { sleep } },
      exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: sqW, reps: 1, effort: 8.0, targetRpe: 8.0, e1rm: roundLoad(sqW / 0.922, 'kg') }] }]
    });
    // Micro 1: Clean 160kg; Micro 2: Rough sick/sleep week 140kg (shielded); Micro 3: Clean rebound 170kg
    U.history = [
      mk('sh6', 18, 170, 'green', 92, 7.5), mk('sh5', 15, 167.5, 'green', 90, 7.5),
      mk('sh4', 11, 140, 'red', 42, 4.5),   mk('sh3', 8,  140, 'red', 45, 4.5),
      mk('sh2', 4,  160, 'green', 90, 7.5), mk('sh1', 0,  160, 'green', 90, 7.5)
    ];
  })();`, sandbox);

  const roughSesSum = vm.runInContext("summarizeSession(U.history[2], U)", sandbox);
  assert.strictEqual(roughSesSum.shielded, true);
  assert(roughSesSum.tips[0].includes('Recovery-context'), `Expected calm recovery-context tip, got ${JSON.stringify(roughSesSum.tips)}`);

  const micros = vm.runInContext("buildMicrocycles(U)", sandbox);
  assert.strictEqual(micros[1].badContext, true, 'Rough sick week microcycle must be tagged badContext');
  assert.strictEqual(micros[1].shieldedCount, 2);

  const mesos = vm.runInContext("buildMesocycles(U)", sandbox);
  assert.strictEqual(mesos[0].shieldedCount, 2);
  const sqM = Array.from(mesos[0].liftDeltas).find(l => l.key === 'squat');
  assert(sqM && sqM.gainPct > 5, `Clean-context Squat delta (160 -> 170kg) must stay >5%, got ${JSON.stringify(sqM)}`);

  // Manual 1-tap toggle in History flips badContext cleanly
  vm.runInContext("togHistBadContext('sh1');", sandbox);
  assert.strictEqual(vm.runInContext("U.history.find(x => x.id === 'sh1').badContext", sandbox), true);
  vm.runInContext("togHistBadContext('sh1');", sandbox);
  assert.strictEqual(vm.runInContext("U.history.find(x => x.id === 'sh1').badContext", sandbox), false);
});


test('v1.14 Multi-Select Gear Modifiers & Retroactive History Editing (Squat Sleeveless+Beltless, Deadlift Beltless+Straps)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.history = [{
      id: 'h_eq1', date: new Date(now - 2*864e5).toISOString(), dayName: 'Day 1', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 2,
      exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 3, effort: 8.0, e1rm: 192.5, equipTags: [], equipTag: null, ctxTag: null }] },
        { liftId: 'sbd_dl', name: 'Comp Deadlift', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 180, reps: 3, effort: 8.0, e1rm: 210, equipTags: [], equipTag: null, ctxTag: null }] }
      ]
    }];
  })();`, sandbox);

  // Retroactively edit logged Squat set to Sleeveless + Beltless via svHist()
  vm.runInContext(`(() => {
    const fakeFd = (map) => ({
      get: k => Array.isArray(map[k]) ? map[k][0] : (map[k] ?? null),
      getAll: k => Array.isArray(map[k]) ? map[k] : (map[k] != null ? [map[k]] : []),
      has: k => k in map
    });
    const OrigFD = globalThis.FormData;
    globalThis.FormData = function(t) { return fakeFd(t._vals); };
    svHist({ preventDefault: () => {}, target: { _vals: { w: '165', r: '3', e: '8', eq: ['sleeveless', 'beltless'], ctx: '' } } }, 'h_eq1', 0, 0);
    svHist({ preventDefault: () => {}, target: { _vals: { w: '180', r: '3', e: '8', eq: ['beltless', 'straps'], ctx: '' } } }, 'h_eq1', 1, 0);
    globalThis.FormData = OrigFD;
  })();`, sandbox);

  const sqAfter = vm.runInContext("U.history[0].exercises[0].sets[0]", sandbox);
  const dlAfter = vm.runInContext("U.history[0].exercises[1].sets[0]", sandbox);
  assert.deepStrictEqual(Array.from(sqAfter.equipTags), ['sleeveless', 'beltless']);
  assert.strictEqual(vm.runInContext("setEquipCtx(U.history[0].exercises[0].sets[0])", sandbox), 'sleeveless+beltless');
  assert.deepStrictEqual(Array.from(dlAfter.equipTags), ['beltless', 'straps']);
  assert.strictEqual(vm.runInContext("setEquipCtx(U.history[0].exercises[1].sets[0])", sandbox), 'beltless+straps');
  const sqBadges = vm.runInContext("setTagBadgesHTML(U.history[0].exercises[0].sets[0], 'squat')", sandbox);
  const dlBadges = vm.runInContext("setTagBadgesHTML(U.history[0].exercises[1].sets[0], 'deadlift')", sandbox);
  assert(sqBadges.includes('Sleeveless') && sqBadges.includes('Beltless'), `Expected both Squat badges, got ${sqBadges}`);
  assert(dlBadges.includes('Beltless') && dlBadges.includes('Straps'), `Expected both Deadlift badges, got ${dlBadges}`);
});

test('v1.14 Expanded PL/SL Tech Breakdowns, New Variations & Opt-In Toggle (togAcceptVar)', () => {
  // 1) All newly added PL & SL variations exist, have compKey, and stay excluded from main-lift tonnage
  ['sbd_fsq','sbd_hbsq','sbd_boxsq','sbd_pinbp','sl_hmu','sl_chin','sl_rdip'].forEach(id => {
    const ex = vm.runInContext(`findEx('${id}')`, sandbox);
    assert(ex && ex.isComp && ex.compKey, `Expected practical variation ${id}`);
    assert.strictEqual(vm.runInContext(`isMainCompLift('${id}')`, sandbox), false);
  });
  // 2) Tech breakdown -> practical variation mappings across PL & SL
  assert.strictEqual(vm.runInContext("pickCompVariation('squat', 'sbd_sq', 'tech', 'pitch')", sandbox), 'sbd_fsq');
  assert.strictEqual(vm.runInContext("pickCompVariation('squat', 'sbd_sq', 'tech', 'depth')", sandbox), 'sbd_boxsq');
  assert.strictEqual(vm.runInContext("pickCompVariation('bench', 'sbd_bp', 'tech', 'mid')", sandbox), 'sbd_pinbp');
  assert.strictEqual(vm.runInContext("pickCompVariation('deadlift', 'sbd_dl', 'tech', 'wedge')", sandbox), 'sbd_pdl');
  assert.strictEqual(vm.runInContext("pickCompVariation('muscleup', 'sl_mu', 'tech', 'dip')", sandbox), 'sl_hmu');
  assert.strictEqual(vm.runInContext("pickCompVariation('pullup', 'sl_pu', 'tech', 'mid')", sandbox), 'sl_chin');
  assert.strictEqual(vm.runInContext("pickCompVariation('dip', 'sl_dip', 'tech', 'lockout')", sandbox), 'sl_pdip');

  // 3) togAcceptVar flips opt-in acceptance cleanly ON and OFF
  vm.runInContext("state.acceptedVars = {}; togAcceptVar('d1_0', 'sbd_fsq');", sandbox);
  assert.strictEqual(vm.runInContext("state.acceptedVars['d1_0']", sandbox), 'sbd_fsq');
  vm.runInContext("togAcceptVar('d1_0', 'sbd_fsq');", sandbox);
  assert.strictEqual(vm.runInContext("state.acceptedVars['d1_0']", sandbox), undefined);
});

test('v1.14 Accessory Resistance Profiles: Catalog Defaults, User Override, Library Filter, AI Scoring & Microcycle Insight', () => {
  vm.runInContext("U.exConfig = {}; state.lResProfile = 'All'; state.lMuscle = 'All'; state.lEquip = 'All'; state.libSearch = '';", sandbox);
  // 1) Accurate biomechanical resistance profile defaults (exercise torque curve)
  assert.strictEqual(vm.runInContext("getExResProfile('ex_h3')", sandbox), 'lengthened', 'Seated Leg Curl = lengthened');
  assert.strictEqual(vm.runInContext("getExResProfile('ex_h2')", sandbox), 'shortened', 'Lying Hamstring Curl = shortened');
  assert.strictEqual(vm.runInContext("getExResProfile('tri_oh_cab')", sandbox), 'lengthened', 'Overhead Cable Tricep Ext = lengthened');
  assert.strictEqual(vm.runInContext("getExResProfile('tri_pd_rope')", sandbox), 'shortened', 'Rope Pushdown = shortened');
  assert.strictEqual(vm.runInContext("getExResProfile('sbd_sq')", sandbox), null, 'Comp main lifts return null');

  // 2) User can override an accessory resistance profile via exConfig
  vm.runInContext("U.exConfig['ex_c6'] = { loadType: 'pin', pinUnit: 'kg', pinStep: 5, resProfile: 'lengthened' };", sandbox);
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c6', U)", sandbox), 'lengthened');

  // 3) Library filtering by Resistance Profile isolates matching accessories
  vm.runInContext("state.lMuscle = 'Hamstrings'; state.lResProfile = 'shortened';", sandbox);
  const libHtml = vm.runInContext("renderLibraryRows()", sandbox);
  assert(libHtml.includes('Lying Hamstring Curl') && !libHtml.includes('Seated Leg Curl'), 'Shortened Hamstrings filter must show Lying Curl and hide Seated Curl');
  vm.runInContext("state.lMuscle = 'All'; state.lResProfile = 'All';", sandbox);

  // 4) AI accessory priority favors Lengthened on Green days & Shortened/lower-damage on Red days
  const gLen = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_h3'), 'pl', new Set(), {}, { status: 'green', score: 92 }).score", sandbox);
  const gSho = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_h2'), 'pl', new Set(), {}, { status: 'green', score: 92 }).score", sandbox);
  const rLen = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_h3'), 'pl', new Set(), {}, { status: 'red', score: 42 }).score", sandbox);
  const rSho = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_h2'), 'pl', new Set(), {}, { status: 'red', score: 42 }).score", sandbox);
  assert(gLen > gSho, `Expected Green Seated Leg Curl (${gLen}) > Lying Curl (${gSho})`);
  assert(rSho > rLen, `Expected Red Lying Curl (${rSho}) > High-EIMD Lengthened Seated Curl (${rLen})`);

  // 5) Microcycle review surfaces shortened-only accessory tip when >=2 sets are all shortened-profile
  vm.runInContext(`(() => {
    U.profile.weeklyDays = 2;
    U.profile.trainMode = 'hyp';
    const base = new Date('2026-11-01T10:00:00.000Z').getTime();
    U.history = [
      { id: 'rp2', date: new Date(base + 3*864e5).toISOString(), dayName: 'Day 2', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 2, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_h2', name: 'Lying Hamstring Curl', muscle: 'Hamstrings', isSbd: false, effortType: 'RIR', sets: [{ weight: 40, reps: 10, effort: 1, e1rm: 55 }] }] },
      { id: 'rp1', date: new Date(base).toISOString(), dayName: 'Day 1', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 2, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_h2', name: 'Lying Hamstring Curl', muscle: 'Hamstrings', isSbd: false, effortType: 'RIR', sets: [{ weight: 40, reps: 10, effort: 1, e1rm: 55 }] }] }
    ];
  })();`, sandbox);
  const mcRp = vm.runInContext("buildMicrocycles(U)", sandbox);
  assert(mcRp[0].tips.some(t => t.includes('shortened-profile')), `Expected shortened-profile microcycle tip, got ${JSON.stringify(mcRp[0].tips)}`);
});

test('v1.14 Fixed Bottom Navigation Bar & Rest Timer Clearance Layout', () => {
  assert(html.includes('position: fixed; bottom: 0;'), 'Nav bar must be fixed at bottom of screen');
  assert(html.includes('bottom: calc(74px + env(safe-area-inset-bottom, 0px))'), 'Rest timer dock must sit above fixed bottom nav bar');
  const navIdx = html.indexOf('<div class="nav-wrap">');
  const mainIdx = html.indexOf('<main class="main">');
  assert(navIdx > mainIdx, 'nav-wrap must render after main inside .shell for bottom navigation');
});


test('v1.15 Scroll-to-Top Fix & Collapsible Coach Setup Drawer in Program', () => {
  assert(html.includes('function scrollTopNow()'), 'scrollTopNow helper must exist');
  assert(html.includes('save(); render(); scrollTopNow(); toast(`${day.name} started`'), 'startSes must call scrollTopNow()');
  assert(html.includes('state.coachSetupOpen=!state.coachSetupOpen'), 'Program tab must include collapsible Coach Setup drawer');
  vm.runInContext("U.profile.trainMode = 'pl'; U.profile.sbdMode = 'auto'; state.coachSetupOpen = false;", sandbox);
  const collapsedHtml = vm.runInContext("renderProgram()", sandbox);
  assert(collapsedHtml.includes('Coach Setup') && collapsedHtml.includes('Open ▾'), 'Coach Setup starts collapsed by default');
  assert(!collapsedHtml.includes('Programming Method (6 Unified)'), 'Detailed method cards stay tucked away while collapsed');
  vm.runInContext("state.coachSetupOpen = true;", sandbox);
  const openHtml = vm.runInContext("renderProgram()", sandbox);
  assert(openHtml.includes('Ramadan / Fasting Mode') && openHtml.includes('Hide ▴'), 'Expanding Coach Setup reveals Ramadan Mode & controls');
  vm.runInContext("state.coachSetupOpen = false;", sandbox);
});

test('v1.15 Advisory Muscle Recovery (<50% Multi-Set Guard): Protects 1-Set Lifters', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.history = [{
      id: 'one_set_q', date: new Date(now - 3*36e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', muscle: 'Quads', eimdTier: 'Low', effortType: 'RIR', sets: [{ weight: 55, reps: 10, effort: 1 }] }]
    }];
  })();`, sandbox);
  const rec = vm.runInContext("computeMuscleRecovery()['Quads']", sandbox);
  assert.strictEqual(rec.multiSet, false, '1-set accessory must NOT set multiSet = true');
  const sqSlot = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'amber', score: 66, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(sqSlot.localRecAdvisory, null, '1-set lifter must not trigger local recovery downgrade/advisory');
});

test('v1.15 Session Context: Conditional 4+ Day Re-Entry, Low-Strain (No Heavy Singles + No Cumulative Penalty) & Guest Gym Isolation', () => {
  // 1) 4+ day gap detector
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.ramadanMode = 'off';
    U.sbdBaselines.squat = 180;
    U.sbdBaselines.updatedAt = { squat: now - 30*864e5 };
    U.history = [{
      id: 'gap1', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, e1rm: 180 }] },
        { liftId: 'ex_q4', name: 'Leg Extension', unit: 'kg', effortType: 'RIR', sets: [{ weight: 50, reps: 10, effort: 1.0, e1rm: 68 }] }
      ]
    }];
  })();`, sandbox);
  assert(vm.runInContext("daysSinceLastRealSession(U)", sandbox) >= 4.9, '5-day gap must trigger >=4d Re-Entry prompt');

  // 2) Re-Entry eases comp top single <=7.0 RPE, trims sets & eases accessories +1 RIR while keeping 1-set intact
  const reComp = vm.runInContext("adjSlot({ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, false, { sesCtx: { reEntry: true } })", sandbox);
  assert.strictEqual(reComp.coachRule, 're_entry');
  assert.strictEqual(reComp.topRpe, 7.0);
  assert.strictEqual(reComp.sets, 2);
  const reAcc = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q4', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q4'), { status: 'green', score: 92 }, 74, U, false, { reEntry: true })", sandbox);
  assert.strictEqual(reAcc.rows.length, 1);
  assert.strictEqual(reAcc.rows[0].w, 50, 'Re-Entry holds load instead of bumping');
  assert.strictEqual(reAcc.rows[0].e, 2, 'Re-Entry eases +1.0 RIR');

  // 3) Low-Strain (migraine / under-fueled) strips heavy braced singles, caps submax <=6.5 RPE, shields session, and does NOT pollute recentBadReady
  const lsComp = vm.runInContext("adjSlot({ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 7.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, false, { sesCtx: { lowStrain: true } })", sandbox);
  assert.strictEqual(lsComp.coachRule, 'low_strain');
  assert.strictEqual(lsComp.topReps, 0, 'Low-Strain must remove heavy braced singles');
  assert(lsComp.val <= 6.5, `Expected Low-Strain working RPE <= 6.5, got ${lsComp.val}`);
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession({ lowStrain: true, readiness: { status: 'green', score: 90 } }).shielded", sandbox), true);
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift(
      { id: 'ls2', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', lowStrain: true, readiness: { status: 'red', score: 45 }, exercises: [] },
      { id: 'ls1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', lowStrain: true, readiness: { status: 'amber', score: 65 }, exercises: [] }
    );
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("analyzeLiftHistory('squat', U).recentBadReady", sandbox), 0, 'Low-Strain migraine sessions must not trigger cumulative systemic fatigue on next healthy day');

  // 4) Guest Gym isolation: huge machine numbers at a guest gym must NOT corrupt home DDP, lastLog, PRs, or 1RM anchor
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift({
      id: 'gg1', date: new Date(now - 10000).toISOString(), bw: 74, unit: 'kg', guestGym: true, readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 220, reps: 1, effort: 8.0, e1rm: 240 }] },
        { liftId: 'ex_q4', name: 'Leg Extension', unit: 'kg', effortType: 'RIR', sets: [{ weight: 120, reps: 12, effort: 1.0, e1rm: 170 }] }
      ]
    });
  })();`, sandbox);
  const homeAnc = vm.runInContext("lastSessionCompE1RM('squat', U)", sandbox);
  assert(homeAnc.val <= 185, `Guest Gym 220kg squat must not overwrite home 180kg anchor, got ${homeAnc.val}`);
  assert.strictEqual(vm.runInContext("lastLog('ex_q4').best.weight", sandbox), 50, 'lastLog must skip Guest Gym 120kg machine weight');
  assert.strictEqual(vm.runInContext("histBestE1RM('ex_q4')", sandbox), 68, 'histBestE1RM must ignore Guest Gym fake PR');
  const guestSum = vm.runInContext("summarizeSession(U.history[0], U)", sandbox);
  assert.strictEqual(guestSum.prLifts.length, 0, 'Guest Gym session must never award PRs');
  assert(guestSum.tips.some(t => t.includes('Guest Gym')), 'Guest Gym summary should explain isolation');
});

test('v1.15 Freestyle Off-Program Sessions: Does Not Advance Day Rotation or Auto Block Week', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.sbdMode = 'auto';
    U.profile.weeklyDays = 3;
    U.profile.ramadanMode = 'off';
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [], items: [] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [] },
      { id: 'd3', name: 'Day 3', sbdSlots: [], items: [] }
    ];
    U.blockState = { blockNum: 1, weekNum: 1, blockWeeks: 4, weekSessionsDone: 1, cycleMode: 'dynamic', phase: 'intro', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    U.history = [{ id: 'reg1', date: new Date(Date.now() - 2*864e5).toISOString(), dayId: 'd1', dayName: 'Day 1', totalSets: 4, exercises: [] }];
    startFreestyleSes();
    addLiveExercise('ex_b1');
    U.activeSession.exercises[0].sets[0].dn = true;
    commitFinSes();
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.history[0].isFreestyle", sandbox), true);
  assert.strictEqual(vm.runInContext("pickAutoDay().id", sandbox), 'd2', 'Day 2 must remain Up Next after a Freestyle session');
  assert.strictEqual(vm.runInContext("U.blockState.weekSessionsDone", sandbox), 1, 'Freestyle session must NOT increment Auto Block weekSessionsDone');
});

test('v1.15 Optional Ramadan / Fasting Mode: Strength Maintenance, Rest Cushion, Block Pause, Shield & Post-Ramadan Re-Entry', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.sbdMode = 'auto';
    U.profile.restMode = 'auto';
    U.profile.ramadanMode = 'pre';
    U.days = [{ id: 'd1', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 4, reps: '3', mode: 'RPE', val: 6.5, rest: 120 }], items: [] }];
    U.blockState = { blockNum: 1, weekNum: 2, blockWeeks: 4, weekSessionsDone: 2, cycleMode: 'dynamic', phase: 'build', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    state.sesCtx = { reEntry: false, lowStrain: false, guestGym: false };
  })();`, sandbox);

  // 1) Pre-Iftar (Fasted) caps top single <=7.0 RPE, trims sets <=2, back-offs <=5.5 RPE & adds +30s rest cushion
  const preSq = vm.runInContext("adjSlot({ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 4, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, false)", sandbox);
  assert.strictEqual(preSq.topRpe, 7.0);
  assert(preSq.sets <= 2, `Expected Fasted sets <= 2, got ${preSq.sets}`);
  assert(preSq.val <= 5.5, `Expected Fasted back-off RPE <= 5.5, got ${preSq.val}`);
  const preRest = vm.runInContext("smartRestForSet({ isSbd: false, cenMult: 0.75, etype: 'RIR', sets: [1] }, { e: 2, top: false }, 0, null)", sandbox);
  assert(preRest.sec >= 105 && preRest.why.includes('Fasted cushion'), `Expected +30s Fasted rest cushion, got ${JSON.stringify(preRest)}`);

  // 2) Ramadan sessions are auto-shielded & pause Auto Block weekSessionsDone
  vm.runInContext(`(() => {
    startSes('d1');
    U.activeSession.exercises[0].sets[0].dn = true;
    commitFinSes();
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.history[0].ramadanMode", sandbox), 'pre');
  assert.strictEqual(vm.runInContext("isBadCircumstanceSession(U.history[0]).shielded", sandbox), true, 'Ramadan sessions must be automatically shielded');
  assert.strictEqual(vm.runInContext("U.blockState.weekSessionsDone", sandbox), 2, 'Auto Block week progression must stay paused during Ramadan');

  // 3) Turning Ramadan Mode OFF arms Re-Entry automatically for next session
  vm.runInContext("setRamadanMode('off');", sandbox);
  assert.strictEqual(vm.runInContext("U.profile.ramadanMode", sandbox), 'off');
  assert.strictEqual(vm.runInContext("state.sesCtx.reEntry", sandbox), true, 'Turning Ramadan Mode OFF must arm Re-Entry');
  vm.runInContext("state.sesCtx.reEntry = false;", sandbox);
});


test('v1.15.1 Configurable Barbell Jump (2.5kg vs 5kg / 5lb vs 10lb): Rounding, Plate Breakdown & Migration', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.barStep = 5;
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("stepW('kg')", sandbox), 5);
  assert.strictEqual(vm.runInContext("roundLoad(62.5, 'kg')", sandbox), 65, '62.5kg rounds cleanly to 5kg increment (65kg) when no 1.25kg plates');
  assert.strictEqual(vm.runInContext("roundLoad(61, 'kg')", sandbox), 60);
  const pb60 = vm.runInContext("plateBreakdown(60, 'kg')", sandbox);
  const pb65 = vm.runInContext("plateBreakdown(65, 'kg')", sandbox);
  assert(!pb60.includes('1.25') && !pb65.includes('1.25'), `Plate breakdown with 5kg barStep must never include 1.25kg plates, got ${pb65}`);
  assert.strictEqual(pb65, '20 + 2.5 /side');
  assert.strictEqual(vm.runInContext("equipStepW(findEx('sbd_bp'), 'kg')", sandbox), 5);

  // Switching back to 2.5kg restores 1.25kg plates & 2.5kg rounding
  vm.runInContext("setBarStep(2.5);", sandbox);
  assert.strictEqual(vm.runInContext("stepW('kg')", sandbox), 2.5);
  assert.strictEqual(vm.runInContext("roundLoad(62.5, 'kg')", sandbox), 62.5);
  assert(vm.runInContext("plateBreakdown(62.5, 'kg')", sandbox).includes('1.25'));

  // LB mode supports 5lb vs 10lb cleanly via migrateProfile
  const migLb = vm.runInContext("migrateProfile({ unit: 'lb', barStep: 10 }, blankUser('m','M').profile)", sandbox);
  assert.strictEqual(migLb.barStep, 10);
  const migKgDef = vm.runInContext("migrateProfile({ unit: 'kg' }, blankUser('m','M').profile)", sandbox);
  assert.strictEqual(migKgDef.barStep, 2.5);
});

test('v1.15.1 Improvised Ascending Ramp Guard: 50x2 -> 60x2 -> 70x2 Does Not Trigger False RPE Creep or Cluster Swap', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.barStep = 5;
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.sbdPrefs.fastSessions = false;
    U.blockHistory = [];
    // User improvised 50x2@5.0 -> 60x2@6.0 -> 70x2@7.5 on a flat 2x2 @ 5.5 slot (asc: false)
    U.history = [
      { id: 'ir1', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 45, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 50, planW: 50, reps: 2, effort: 5.0, targetRpe: 5.5, top: false, asc: false },
          { weight: 60, planW: 50, reps: 2, effort: 6.0, targetRpe: 5.5, top: false, asc: false },
          { weight: 70, planW: 60, reps: 2, effort: 7.5, targetRpe: 5.5, top: false, asc: false }
        ] }] }
    ];
  })();`, sandbox);
  const bpTel = vm.runInContext("analyzeLiftHistory('bench', U)", sandbox);
  assert.strictEqual(bpTel.avgIntraRpeCreep, 0, `Improvised 50->60->70kg ramp must yield 0 RPE creep, got ${bpTel.avgIntraRpeCreep}`);
  assert.strictEqual(bpTel.avgIntraDropPct, 0, `Improvised ramp must not trigger false e1RM drop-off, got ${bpTel.avgIntraDropPct}`);
  const nextBp = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 2, reps: '2', mode: 'RPE', val: 5.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.notStrictEqual(nextBp.progStyle, 'cluster', 'Improvised ascending ramp must NEVER trigger a false Cluster swap');
  vm.runInContext("U.profile.barStep = 2.5;", sandbox);
});


test('v1.16 Upgrade 1: Learned Gear Ratios, Live 1-Tap Gear Scaling & Comp Raw Projection from Modified Block', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.profile.trainMode = 'pl';
    U.sbdBaselines.squat = 200;
    U.sbdBaselines.updatedAt = { squat: now - 40*864e5 };
    // Pair 4 Comp Raw (200kg e1RM) & Beltless (180kg e1RM -> 0.90 true ratio) Squat exposures within 28d
    U.history = [
      { id: 'gr8', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, equipTags: ['beltless'], equipTag: 'beltless' }] }] },
      { id: 'gr7', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTags: [], equipTag: null }] }] },
      { id: 'gr6', date: new Date(now - 9*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, equipTags: ['beltless'], equipTag: 'beltless' }] }] },
      { id: 'gr5', date: new Date(now - 12*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTags: [], equipTag: null }] }] },
      { id: 'gr4', date: new Date(now - 16*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, equipTags: ['beltless'], equipTag: 'beltless' }] }] },
      { id: 'gr3', date: new Date(now - 19*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTags: [], equipTag: null }] }] },
      { id: 'gr2', date: new Date(now - 23*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, equipTags: ['beltless'], equipTag: 'beltless' }] }] },
      { id: 'gr1', date: new Date(now - 26*864e5).toISOString(), bw: 74, unit: 'kg', exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTags: [], equipTag: null }] }] }
    ];
  })();`, sandbox);
  const gr = vm.runInContext("getGearRatio('squat', 'beltless', U)", sandbox);
  assert.strictEqual(gr.learned, true);
  assert(gr.ratio >= 0.88 && gr.ratio <= 0.91, `Expected learned beltless ratio ~0.892, got ${gr.ratio}`);

  // Live 1-tap Gear Scaling when toggling Beltless on an unlogged Squat set
  vm.runInContext(`(() => {
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 92 },
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', spec: '2×3 @ RPE 7.0', warmW: 160,
        sets: [
          { w: 160, planW: 160, r: 3, planR: 3, e: 7.0, planE: 7.0, dn: false, custom: false, equipTags: [], equipTag: null, ctxTag: null },
          { w: 160, planW: 160, r: 3, planR: 3, e: 7.0, planE: 7.0, dn: false, custom: false, equipTags: [], equipTag: null, ctxTag: null }
        ]
      }]
    };
    togSetEquip(0, 0, 'beltless');
  })();`, sandbox);
  const gSug = vm.runInContext("U.activeSession.exercises[0].gearSug", sandbox);
  assert(gSug && gSug.toCtx === 'beltless' && gSug.newW < 150, `Expected 1-tap gear scale down from 160kg -> ~142.5kg, got ${JSON.stringify(gSug)}`);
  vm.runInContext("applyGearSug(0);", sandbox);
  assert(vm.runInContext("U.activeSession.exercises[0].sets[0].w", sandbox) < 150, 'Applying gear scaling updates unlogged sets');
  vm.runInContext("undoAutoReg();", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].w", sandbox), 160, '1-tap Undo restores original Comp Raw weights');
  vm.runInContext("U.activeSession = null;", sandbox);

  // Beltless-only recent block still provides Comp Raw equivalent projection in projectMeetAttempts()
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [{
      id: 'bo1', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg',
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 165, reps: 1, effort: 8.0, equipTags: ['beltless'], equipTag: 'beltless' }] }]
    }];
  })();`, sandbox);
  const proj = vm.runInContext("projectMeetAttempts('squat', U)", sandbox);
  assert.strictEqual(proj.ctx, 'beltless');
  assert(proj.rawProj && proj.rawProj.third > proj.third + 5, `Expected Comp Raw equivalent > beltless 3rd, got ${JSON.stringify(proj)}`);
});

test('v1.16 Upgrade 2: Personal Recovery Speed & Compounding Multi-Session Fatigue', () => {
  // 1) Fast Quad recoverer (sharp RPE & e1RM on 24h turnarounds) learns persMult < 1.0
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.sysSens = 1.0;
    const mk = (id, hrsAgo) => ({
      id, date: new Date(now - hrsAgo*36e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 5.0, readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, muscle: 'Quads', effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 6.5, targetRpe: 6.5 }] }]
    });
    U.history = [mk('pr5', 12), mk('pr4', 36), mk('pr3', 60), mk('pr2', 84), mk('pr1', 108)];
  })();`, sandbox);
  const fastRec = vm.runInContext("learnPersonalRecovery(U)['Quads']", sandbox);
  assert(fastRec.mult < 0.92, `Fast 24h turnaround recoverer should learn mult < 0.92, got ${fastRec.mult}`);
  assert(vm.runInContext("computeMuscleRecovery()['Quads'].persMult", sandbox) < 0.92);

  // 2) Compounding fatigue across 3+ consecutive hot sessions with rising central load triggers dynamic pivot & Polarized protection
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.blockState = { blockNum: 1, weekNum: 4, blockWeeks: 4, weekSessionsDone: 3, cycleMode: 'dynamic', phase: 'peak', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    U.history = [
      { id: 'cf5', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 12, readiness: { status: 'green', score: 82 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 8.0, targetRpe: 7.0 }] }] },
      { id: 'cf4', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 12, readiness: { status: 'green', score: 84 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 8.0, targetRpe: 7.0 }] }] },
      { id: 'cf3', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 12, readiness: { status: 'green', score: 85 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 7.5, targetRpe: 7.0 }] }] },
      { id: 'cf2', date: new Date(now - 12*864e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 5, readiness: { status: 'green', score: 92 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 7.0, targetRpe: 7.0 }] }] },
      { id: 'cf1', date: new Date(now - 18*864e5).toISOString(), bw: 74, unit: 'kg', totalCentral: 5, readiness: { status: 'green', score: 92 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 160, reps: 3, effort: 7.0, targetRpe: 7.0 }] }] }
    ];
  })();`, sandbox);
  const cf = vm.runInContext("computeCompoundingFatigue(U)", sandbox);
  assert.strictEqual(cf.ready, true);
  assert.strictEqual(cf.status, 'compounding', `Expected compounding fatigue status, got ${JSON.stringify(cf)}`);
  const gate = vm.runInContext("evaluateDynamicWeekGate(U)", sandbox);
  assert.strictEqual(gate.shouldPivot, true, 'Compounding fatigue must trigger dynamic pivot before a miss occurs');
});

test('v1.16 Upgrade 3: Per-Lift Stress Sensitivity (Resilient Deadlift vs Fragile Bench on Amber Readiness)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'strict';
    U.profile.sbdMode = 'auto';
    U.profile.ramadanMode = 'off';
    U.blockState = { blockNum: 1, weekNum: 2, blockWeeks: 4, weekSessionsDone: 0, cycleMode: 'fixed', phase: 'build', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    state.sesCtx = { reEntry: false, lowStrain: false, guestGym: false };
    // Deadlift hits target cleanly on Amber/short-sleep days; Bench overshoots +1.5 RPE & strips bar under stress
    const mk = (id, d, st, slp, dlRpe, bpRpe, bpW) => ({
      id, date: new Date(now - d*864e5).toISOString(), bw: 74, unit: 'kg',
      readiness: { status: st, score: st === 'green' ? 92 : 66, ci: { sleep: slp, fatigue: st === 'green' ? 2 : 4, energy: st === 'green' ? 4 : 2 } },
      exercises: [
        { liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, planW: 190, reps: 1, effort: dlRpe, targetRpe: 7.5 }] },
        { liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: bpW, planW: 100, reps: 1, effort: bpRpe, targetRpe: 7.5 }] }
      ]
    });
    U.history = [
      mk('ss5', 2,  'amber', 5.5, 7.5, 9.0, 92.5),
      mk('ss4', 5,  'green', 7.5, 7.5, 7.5, 100),
      mk('ss3', 9,  'amber', 5.5, 7.5, 9.0, 92.5),
      mk('ss2', 13, 'green', 7.5, 7.5, 7.5, 100),
      mk('ss1', 17, 'amber', 5.5, 7.5, 9.0, 92.5)
    ];
  })();`, sandbox);
  const dlSens = vm.runInContext("computeLiftStressSensitivity('deadlift', U)", sandbox);
  const bpSens = vm.runInContext("computeLiftStressSensitivity('bench', U)", sandbox);
  assert.strictEqual(dlSens.level, 'resilient');
  assert.strictEqual(bpSens.level, 'fragile');

  const amb = "{ status: 'amber', score: 66, cappedPatterns: new Set() }";
  const dlSlot = vm.runInContext(`adjSlot({ liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '2', mode: 'RPE', val: 6.0 }, ${amb}, false, false)`, sandbox);
  const bpSlot = vm.runInContext(`adjSlot({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.5 }, ${amb}, false, false)`, sandbox);
  assert.strictEqual(dlSlot.topRpe, 7.5, 'Resilient Deadlift preserves top single RPE on mild Amber day');
  assert.strictEqual(dlSlot.sets, 3, 'Resilient Deadlift keeps planned sets on mild Amber day');
  assert.strictEqual(bpSlot.topRpe, 6.5, 'Fragile Bench gets extra Amber protection (-1.0 RPE)');
  assert.strictEqual(bpSlot.sets, 2, 'Fragile Bench trims volume on Amber day');
});

test('v1.16 Upgrade 4: Final Warm-Up Speed Readout (Fast / Normal / Heavy + Light-Day Speed Guardrail)', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.profile.autoRegLoad = false;
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 92 },
      exercises: [
        {
          liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', method: 'anchor', spec: '1×1 @ RPE 8.0 + 2×3 @ RPE 6.0', warmW: 160, warmOpen: true, autoSug: null,
          sets: [
            { w: 160, planW: 160, r: 1, planR: 1, e: 8.0, planE: 8.0, dn: false, top: true, custom: false },
            { w: 135, planW: 135, r: 3, planR: 3, e: 6.0, planE: 6.0, dn: false, top: false, custom: false }
          ]
        },
        {
          liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, isComp: true, compKey: 'bench', etype: 'RPE', method: 'polarized', spec: '3×3 @ RPE 5.5', warmW: 80, warmOpen: true, autoSug: null,
          sets: [
            { w: 80, planW: 80, r: 3, planR: 3, e: 5.5, planE: 5.5, dn: false, top: false, custom: false }
          ]
        }
      ]
    };
  })();`, sandbox);

  // 1) Heavy day + Warm-up felt Heavy -> proactively suggests trim before Working Set 1 & Apply scales Set 1+ cleanly
  vm.runInContext("setWarmFeel(0, 'heavy');", sandbox);
  const sqH = vm.runInContext("U.activeSession.exercises[0].autoSug", sandbox);
  assert(sqH && sqH.fromWarmup && sqH.type === 'drop' && sqH.newW < 160, `Expected warm-up Heavy drop suggestion, got ${JSON.stringify(sqH)}`);
  vm.runInContext("applyAutoSug(0, 'apply');", sandbox);
  assert(vm.runInContext("U.activeSession.exercises[0].sets[0].w", sandbox) < 160, 'Applying warm-up drop scales Set 1');
  vm.runInContext("undoAutoReg();", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].w", sandbox), 160);

  // 2) Heavy Green day + Warm-up felt Fast -> offers modest +2.5% bump
  vm.runInContext("setWarmFeel(0, 'fast');", sandbox);
  const sqF = vm.runInContext("U.activeSession.exercises[0].autoSug", sandbox);
  assert(sqF && sqF.fromWarmup && sqF.type === 'bump' && sqF.newW > 160, `Expected +2.5% bump on heavy Green day, got ${JSON.stringify(sqF)}`);

  // 3) Light/Speed day (RPE 5.5) + Warm-up felt Fast -> NEVER suggests adding weight!
  vm.runInContext("setWarmFeel(1, 'fast');", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].autoSug", sandbox), null, 'Light/speed day Fast warm-up must NEVER suggest adding weight');

  // 4) Light/Speed day + Warm-up felt Heavy -> still catches sluggish neural day & offers trim
  vm.runInContext("setWarmFeel(1, 'heavy');", sandbox);
  const bpH = vm.runInContext("U.activeSession.exercises[1].autoSug", sandbox);
  assert(bpH && bpH.fromWarmup && bpH.type === 'drop' && bpH.newW < 80, 'Light/speed day Heavy warm-up should still offer a small trim');
  vm.runInContext("U.activeSession = null;", sandbox);
});

test('v1.16 Upgrade 5: Volume-Agnostic Accessory-to-Main-Lift Transfer Memory (1-Set & Multi-Set Compatible)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.unit = 'kg';
    U.exConfig = {};
    U.blockHistory = [];
    // Block 1 (high Squat gain +5%): 1-set high-frequency Hack Squat (Lengthened)
    // Block 2 (flat Squat +0.5%): 3-set Leg Extension (Shortened)
    U.history = [
      { id: 'at_b2_2', date: new Date(now - 2*864e5).toISOString(), blockNum: 2, blockTag: 'Block 2 · Wk 3', bw: 74, unit: 'kg', readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, effortType: 'RIR', sets: [{ weight: 55, reps: 10, effort: 1 }, { weight: 55, reps: 10, effort: 1 }, { weight: 55, reps: 10, effort: 1 }] }] },
      { id: 'at_b2_1', date: new Date(now - 8*864e5).toISOString(), blockNum: 2, blockTag: 'Block 2 · Wk 2', bw: 74, unit: 'kg', readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, effortType: 'RIR', sets: [{ weight: 55, reps: 10, effort: 1 }, { weight: 55, reps: 10, effort: 1 }, { weight: 55, reps: 10, effort: 1 }] }] },
      { id: 'at_b1_3', date: new Date(now - 24*864e5).toISOString(), blockNum: 1, blockTag: 'Block 1 · Wk 3', bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', isSbd: false, effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1 }] }] },
      { id: 'at_b1_2', date: new Date(now - 28*864e5).toISOString(), blockNum: 1, blockTag: 'Block 1 · Wk 2', bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', isSbd: false, effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1 }] }] },
      { id: 'at_b1_1', date: new Date(now - 32*864e5).toISOString(), blockNum: 1, blockTag: 'Block 1 · Wk 1', bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', isSbd: false, effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1 }] }] }
    ];
    const bs1 = { weekNum: 3, startBaselines: { squat: 170 }, peakWeekByLift: { squat: 3 }, peakSysByLift: { squat: 180 }, liftTools: { squat: { exposures: 6, progCounts: { straight: 6 }, topCounts: { fresh_1: 6 }, varUses: 0, rpeDriftSum: 0, rpeDriftN: 6, missCount: 0, techCount: 0, readySum: 550, readyN: 6 } } };
    const bs2 = { weekNum: 3, startBaselines: { squat: 180 }, peakWeekByLift: { squat: 3 }, peakSysByLift: { squat: 181 }, liftTools: { squat: { exposures: 6, progCounts: { straight: 6 }, topCounts: { fresh_1: 6 }, varUses: 0, rpeDriftSum: 0, rpeDriftN: 6, missCount: 0, techCount: 0, readySum: 540, readyN: 6 } } };
    archiveCompletedBlock(1, bs1, U);
    archiveCompletedBlock(2, bs2, U);
  })();`, sandbox);
  const tr = vm.runInContext("getAccessoryTransferInsights('squat', U)", sandbox);
  assert.strictEqual(tr.ready, true);
  assert.strictEqual(tr.bestBlockNum, 1);
  assert.strictEqual(tr.dominantProfile, 'lengthened');
  assert(tr.summary.includes('Hack Squat') && tr.summary.includes('Lengthened'), `Expected Hack Squat + Lengthened transfer insight, got ${tr.summary}`);
  const reasonHtml = vm.runInContext("buildCoachReasonHTML('squat', 'Level 0 Hold', '')", sandbox);
  assert(reasonHtml.includes('Accessory Transfer:') && reasonHtml.includes('Signal Confidence') && reasonHtml.includes('Stress &amp; Recovery Profile'), 'Coach Reasoning modal must display v1.16 intelligence receipts');
});

test('v1.16 Upgrade 6: Confidence-Scaled Decisions (Holds Quiet on Noisy/Thin Data While Keeping Safety Rails Active)', () => {
  const lowC = vm.runInContext("computeSignalConfidence({ count: 1, effErrCount: 1, recentMissCount: 0, recentTechCount: 0, shieldedRecentCount: 2, daysSinceLatest: 25, gainPct: null, avgEffError: 0 })", sandbox);
  const hiC = vm.runInContext("computeSignalConfidence({ count: 4, effErrCount: 3, recentMissCount: 0, recentTechCount: 0, shieldedRecentCount: 0, daysSinceLatest: 2, gainPct: 2.0, avgEffError: 0 })", sandbox);
  assert.strictEqual(lowC.tier, 'low', `Expected low confidence on 1 stale shielded session, got ${JSON.stringify(lowC)}`);
  assert.strictEqual(hiC.tier, 'high', `Expected high confidence on 4 clean recent sessions, got ${JSON.stringify(hiC)}`);

  // Low-confidence noisy/shielded Set-1 overshoot stays quiet instead of prematurely deploying Fatigued 1x1,
  // while Acute Joint-Watch (>= 5.0) STILL fires immediately regardless of low confidence!
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.sbdPrefs.fastSessions = false;
    U.blockHistory = [];
    U.history = [
      { id: 'lc2', date: new Date(now - 24*864e5).toISOString(), bw: 74, unit: 'kg', badContext: true, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 9.0, targetRpe: 7.5, top: true },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false }
        ] }] },
      { id: 'lc1', date: new Date(now - 28*864e5).toISOString(), bw: 74, unit: 'kg', badContext: true, readiness: { status: 'green', score: 90 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
          { weight: 92.5, planW: 92.5, reps: 1, effort: 8.5, targetRpe: 7.5, top: true },
          { weight: 80, planW: 80, reps: 3, effort: 6.0, targetRpe: 6.0, top: false }
        ] }] }
    ];
  })();`, sandbox);
  const jointSafe = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 7.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'amber', score: 65, cappedPatterns: new Set(['bench']) }, false, U, false)", sandbox);
  assert.strictEqual(jointSafe.coachRule, 'joint', 'Hard safety rails must ALWAYS bypass confidence gating');
  vm.runInContext("U.blockHistory = [];", sandbox);
});


test('v1.16.1 Movement-Family Catalog: Consolidated Families, New Practical Options & Complete Removal of Impractical Lifts', () => {
  // 1) All 39 Movement Families map to valid active exercises with unique liftIds
  const famCheck = vm.runInContext(`(() => {
    const ids = new Set();
    let bad = [];
    EX_FAMILIES.forEach(f => f.opts.forEach(([id]) => {
      if (!BASE_EX_MAP.has(id) || ids.has(id)) bad.push(id);
      ids.add(id);
    }));
    return { famCount: EX_FAMILIES.length, optCount: ids.size, baseCount: BASE_EX.length, bad };
  })()`, sandbox);
  assert.strictEqual(famCheck.famCount, 39, `Expected 39 clean movement families, got ${famCheck.famCount}`);
  assert.strictEqual(famCheck.bad.length, 0, `Invalid or duplicate family IDs: ${JSON.stringify(famCheck.bad)}`);
  assert.strictEqual(famCheck.optCount, famCheck.baseCount, 'Every BASE_EX entry must belong to exactly one Movement Family');

  // 2) Removed/merged impractical lifts are completely excluded from allEx() & AI pools, yet still resolve via findEx() for legacy history
  const removed = ['sl_musbd','sl_sbdip','ex_c5','sbd_haltdl','sbd_brdbp','sl_topdip','sl_smu','sl_cbmu','sl_ecmu','sl_c2bpu','sl_ipu','ex_l3','ex_a3','ex_u2','ex_s2','sl_pindip','sl_mpup','sbd_2pbp','tri_sa_cab','ex_q5','ex_l5','ex_l7','ex_l8','ex_c7'];
  removed.forEach(id => {
    assert.strictEqual(vm.runInContext(`allEx().some(e => e.id === '${id}')`, sandbox), false, `Removed lift ${id} must NOT appear in active catalog`);
    const leg = vm.runInContext(`findEx('${id}')`, sandbox);
    assert(leg && leg.legacy === true, `Removed lift ${id} must still resolve via LEGACY_EX_MAP for old history`);
  });

  // 3) Every ID in FAULT_VAR_MAP and SBD_VAR_POOL resolves to an active BASE_EX variation
  const poolCheck = vm.runInContext(`(() => {
    const missing = [];
    Object.values(SBD_VAR_POOL).flat().forEach(id => { if (!BASE_EX_MAP.has(id)) missing.push(id); });
    Object.values(FAULT_VAR_MAP).forEach(m => Object.values(m).flat().forEach(id => { if (!BASE_EX_MAP.has(id)) missing.push(id); }));
    return missing;
  })()`, sandbox);
  assert.strictEqual(poolCheck.length, 0, `AI pools must not reference removed IDs: ${JSON.stringify(poolCheck)}`);
});

test('v1.16.1 Biomechanical Additions: Keenan Flap (Frontal/Sagittal), DB Pullover Tricep/Chest Bias, Pec Deck, Cable Fly Angles & Universal L/R', () => {
  // 1) Keenan Flap Frontal & Sagittal default to Unilateral L/R and Lengthened profile
  assert.strictEqual(vm.runInContext("isDefaultUnilateral(findEx('ex_l10')) && isDefaultUnilateral(findEx('ex_l11'))", sandbox), true);
  assert.strictEqual(vm.runInContext("getExResProfile('ex_l10') === 'lengthened' && getExResProfile('ex_l11') === 'lengthened'", sandbox), true);

  // 2) Leg Press, Lat Pulldown, Overhead Tricep Extension (Cable & DB), Cable Fly all support L/R toggle
  ['ex_q3', 'ex_l1', 'ex_l2', 'tri_oh_cab', 'tri_inc_db', 'tri_cab', 'ex_c6', 'ex_c9', 'ex_c10'].forEach(id => {
    assert.strictEqual(vm.runInContext(`supportsUnilateral(findEx('${id}'))`, sandbox), true, `Expected ${id} to support L/R unilateral toggle`);
  });
  assert.strictEqual(vm.runInContext("supportsUnilateral(findEx('tri_ez'))", sandbox), false, 'EZ-Bar stays bilateral');

  // 3) DB Pullover carries Chest 1.0 + Triceps 0.5 + Lats 0.25 and auto-selects when filtering Triceps in Library
  const dbP = vm.runInContext("getMuscleWeights(findEx('ex_c0'))", sandbox);
  assert.strictEqual(dbP.Chest, 1.0);
  assert.strictEqual(dbP.Triceps, 0.5);
  assert.strictEqual(dbP.Lats, 0.25);
  const triPullover = vm.runInContext("buildFamilyEntries({ muscle: 'Triceps' }).find(e => e.id === 'fam_plov')", sandbox);
  assert(triPullover && triPullover.active.id === 'ex_c0', 'Filtering Triceps must surface Pullover with DB Pullover pre-selected');

  // 4) Pec Deck has both Handles (ex_c11) and Elbow-Padded (ex_c1); Bicep Curl keeps both Recline DB (ex_b1) & Incline DB (ex_b6)
  assert.strictEqual(vm.runInContext("getExFamily('ex_c11').id === 'fam_pecd' && getExFamily('ex_c1').id === 'fam_pecd'", sandbox), true);
  assert.strictEqual(vm.runInContext("getExFamily('ex_b1').id === 'fam_bcur' && getExFamily('ex_b6').id === 'fam_bcur'", sandbox), true);
  assert.strictEqual(vm.runInContext("findEx('sl_hmu').name", sandbox), 'High Pull');
  assert.strictEqual(vm.runInContext("findEx('ex_l4').name", sandbox), 'Cable Pullover');
  assert.strictEqual(vm.runInContext("findEx('tri_inc_db').name", sandbox), 'DB Overhead Tricep Extension');
  assert.strictEqual(vm.runInContext("findEx('tri_cab').name", sandbox), 'Cable Tricep Extension');
});

test('v1.16.1 Smart Movement-Family Search, Library Option Switching & Isolated Lift-ID History', () => {
  // 1) Searching specific option ("Bayesian", "Low-to-High", "Keenan") matches parent family with exact option
  const bay = vm.runInContext("buildFamilyEntries({ q: 'bayesian' })", sandbox);
  assert.strictEqual(bay.length, 1);
  assert.strictEqual(bay[0].active.id, 'ex_b2');

  const lth = vm.runInContext("buildFamilyEntries({ q: 'low-to-high' })", sandbox);
  assert.strictEqual(lth.length, 1);
  assert.strictEqual(lth[0].active.id, 'ex_c9');
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c9')", sandbox), 'lengthened');
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c10')", sandbox), 'shortened');

  // 2) Searching family name ("Lateral Raise") returns all 3 options with distinct IDs so DB / Cable / Machine never collide
  const lat = vm.runInContext("buildFamilyEntries({ q: 'lateral raise' })", sandbox);
  assert.strictEqual(lat.length, 1);
  assert.deepStrictEqual(Array.from(lat[0].opts.map(o => o.ex.id)), ['ex_s8', 'ex_s5', 'ex_s3']);

  // 3) Library HTML renders Movement Family option pills and switches active selection cleanly
  vm.runInContext("state.libSearch = ''; state.lMuscle = 'Lats'; state.lEquip = 'All'; state.lResProfile = 'All'; state.famSel = {};", sandbox);
  const latLib = vm.runInContext("renderLibraryRows()", sandbox);
  assert(latLib.includes('Lat Pulldown') && latLib.includes('Keenan Flap') && latLib.includes('Frontal Plane') && latLib.includes('Sagittal Plane'), 'Lats library must show Lat Pulldown & Keenan Flap option pills');
  vm.runInContext("pickLibFamOpt('fam_lpd', 'ex_l9');", sandbox);
  assert.strictEqual(vm.runInContext("state.famSel['fam_lpd']", sandbox), 'ex_l9');
  vm.runInContext("state.lMuscle = 'All'; state.famSel = {};", sandbox);
});


test('v1.16.2 Catalog Accuracy: Evidence-Clean Bicep/Tricep Labels, Muscle-Up BW Option & Standard Pec Deck Profile', () => {
  // 1) Biceps curls avoid unsupported Long Head / Short Head isolation claims
  ['ex_b1', 'ex_b6', 'ex_b2', 'ex_b3', 'ex_b5'].forEach(id => {
    const reg = vm.runInContext(`findEx('${id}').region`, sandbox);
    assert(!/long head|short head/i.test(reg), `Bicep curl ${id} should not claim head isolation: ${reg}`);
  });
  assert(vm.runInContext("findEx('ex_b4').region", sandbox).includes('Brachialis'));

  // 2) Triceps arm-by-side pushdowns/extensions reflect all 3 heads instead of excluding the long head
  ['tri_cab', 'tri_mach', 'tri_pd_bar', 'tri_pd_rope'].forEach(id => {
    const reg = vm.runInContext(`findEx('${id}').region`, sandbox);
    assert(reg.includes('All 3 Heads'), `Expected All 3 Heads on ${id}, got ${reg}`);
  });
  assert(vm.runInContext("findEx('tri_oh_cab').region", sandbox).includes('Long-Length Stretch'));

  // 3) Muscle-Up family option matches Pull-Up & Dip as "Weighted / BW" and accepts 0 = BW
  assert.strictEqual(vm.runInContext("findEx('sl_mu').optLabel", sandbox), 'Weighted / BW');
  assert(vm.runInContext("findEx('sl_mu').region", sandbox).includes('BW or +Belt'));
  assert.strictEqual(vm.runInContext("fmtBeltWeight(0, true, 'kg')", sandbox), 'BW');

  // 4) Standard Pec Deck defaults to Shortened while Elbow-Padded stays Lengthened, and user override still works
  vm.runInContext("U.exConfig = {};", sandbox);
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c11', U)", sandbox), 'shortened');
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c1', U)", sandbox), 'lengthened');
  vm.runInContext("U.exConfig['ex_c11'] = { resProfile: 'lengthened' };", sandbox);
  assert.strictEqual(vm.runInContext("getExResProfile('ex_c11', U)", sandbox), 'lengthened', 'User override must flip Pec Deck to lengthened');
  vm.runInContext("U.exConfig = {};", sandbox);
});


test('v1.17 UX & Catalog: Permanent Weekly Sets per Muscle, Optional PL Bodyweight & Pure-Lat Keenan Flap', () => {
  // 1) Weekly Sets per Muscle stays permanently expanded on Program tab (non-collapsible)
  vm.runInContext("state.volOpen = false;", sandbox);
  const volCard = vm.runInContext("renderWeeklyVolumeCard()", sandbox);
  assert(!volCard.includes('onclick="togWeeklyVol()"') && !volCard.includes('weekly-vol-chev'), 'Weekly Sets per Muscle must stay non-collapsible');
  assert(volCard.includes('Submax sets'), 'Weekly Sets body must always render expanded');
  vm.runInContext("state.volOpen = true;", sandbox);

  // 2) Powerlifting mode enables optional pre-session BW UI & live BW pill while distinguishing from SL belt math
  vm.runInContext("U.profile.trainMode = 'pl'; U.profile.isPowerlifter = true;", sandbox);
  const plDay = { id: 'd_pl', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq' }], items: [{ liftId: 'ex_q4', sets: 1 }] };
  assert.strictEqual(vm.runInContext(`needsBodyweightUI(${JSON.stringify(plDay)})`, sandbox), true, 'PL mode must show optional BW input');
  assert.strictEqual(vm.runInContext(`hasUsesBwLift(${JSON.stringify(plDay)})`, sandbox), false, 'Pure PL day without usesBW lifts shows optional BW subtitle');

  // 3) Keenan Flap Frontal & Sagittal credit ONLY Lats (no Upper Back synergist, no Cuffed/Plane tags in region)
  ['ex_l10', 'ex_l11'].forEach(id => {
    const mw = vm.runInContext(`getMuscleWeights(findEx('${id}'))`, sandbox);
    assert.deepStrictEqual(Object.assign({}, mw), { Lats: 1.0 }, `Expected pure Lats on ${id}, got ${JSON.stringify(mw)}`);
    assert.strictEqual(vm.runInContext(`findEx('${id}').region`, sandbox), 'Lats');
  });
});

test('v1.17 AI Brain 1: Shielded & Guest Gym Sessions Never Leak into RPE Bias, Slope, Variation Ratio, Meet Attempts or Accessory DDP', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.exConfig = { ex_q1: { loadType: 'plate' } };
    // 1) Accessory DDP: Clean Green 100kgx8 followed by shielded Low-Strain/Red eased 90kgx6 -> next Green session snaps back to 100kg!
    U.history = [
      { id: 'sh_acc', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', lowStrain: true, badContext: true, readiness: { status: 'red', score: 42 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [{ weight: 90, reps: 6, effort: 2.0, targetRpe: 8.0 }] }] },
      { id: 'cl_acc', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1.0, targetRpe: 9.0 }] }] }
    ];
  })();`, sandbox);
  const ddpAfterShield = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(ddpAfterShield.rows[0].w, 100, 'DDP must anchor to last clean 100kg session instead of shielded 90kg off-day');
  assert.strictEqual(ddpAfterShield.rows[0].r, 9, 'DDP climbs +1 rep from clean 8 -> 9');

  // 2) RPE Bias & Meet Attempt Projections ignore Guest Gym & shielded sessions
  vm.runInContext(`(() => {
    const now = Date.now();
    const mkBad = (id, d, extra) => ({
      id, date: new Date(now - d*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 90 }, ...extra,
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 120, planW: 95, reps: 1, effort: 7.5, targetRpe: 7.5, ctxTag: 'grind' }] }]
    });
    U.history = [
      mkBad('gb4', 2, { guestGym: true }),
      mkBad('gb3', 5, { badContext: true }),
      mkBad('gb2', 8, { ramadanMode: 'pre' }),
      mkBad('gb1', 11, { lowStrain: true })
    ];
  })();`, sandbox);
  const bias = vm.runInContext("computeLiftRpeBias('bench', U)", sandbox);
  assert.strictEqual(bias.samples, 0, 'Shielded & Guest Gym sessions must not enter RPE bias calibration');
  assert.strictEqual(bias.ready, false);

  // Guest Gym 250kg squat must not inflate Meet Attempt Projection over home 180kg baseline
  vm.runInContext(`(() => {
    const now = Date.now();
    U.sbdBaselines.squat = 180;
    U.history = [{ id: 'gg_meet', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', guestGym: true,
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 230, reps: 1, effort: 8.0 }] }] }];
  })();`, sandbox);
  const sqProj = vm.runInContext("projectMeetAttempts('squat', U)", sandbox);
  assert.strictEqual(sqProj.third, 180, 'Guest Gym squat must not inflate Meet Attempt Projection');
});

test('v1.17 AI Brain 2: Powerlifting Weight-Cut Awareness (Caps Bench/Squat RPE, Protects Relative Strength, Keeps Deadlift Resilient)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.blockHistory = [];
    U.blockState = defBlockState(U.sbdBaselines, 'full');
    state.ci.bw = 72.0; // -2.7% cut from 74.0kg over 21 days!
    // Flat absolute Bench 100kg across 22d while BW dropped 74 -> 72kg (+2.8% relative strength gain!)
    U.history = [
      { id: 'wc4', date: new Date(now - 2*864e5).toISOString(), bw: 72.0, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'wc3', date: new Date(now - 8*864e5).toISOString(), bw: 73.0, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'wc2', date: new Date(now - 15*864e5).toISOString(), bw: 74.0, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] },
      { id: 'wc1', date: new Date(now - 22*864e5).toISOString(), bw: 74.0, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 8.0, targetRpe: 8.0, top: true }] }] }
    ];
  })();`, sandbox);
  const bpH = vm.runInContext("analyzeLiftHistory('bench', U)", sandbox);
  assert(bpH.bwDeltaPct <= -2.0, `Expected <= -2% BW shift, got ${bpH.bwDeltaPct}`);
  assert(bpH.relGainPct >= 2.0, `Expected relative strength gain >= +2%, got ${bpH.relGainPct}`);
  const bpCut = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.5, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(bpCut.topRpe, 7.5, 'Bench top single capped to RPE 7.5 during active weight cut');
  assert.strictEqual(bpCut.coachRule, 'bw_cut');
  assert.strictEqual(bpCut.suggestedVar, null, 'Relative strength gain during weight cut must NOT trigger false plateau variation');
  // Deadlift stays resilient (not capped by plWeightCut)
  const dlCut = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 2, reps: '2', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(dlCut.topRpe, 8.0, 'Deadlift remains resilient during weight cut');
  vm.runInContext("state.ci.bw = 74;", sandbox);
});

test('v1.17 AI Brain 3: Rest-Aware Live Autoregulation (Rushed Rest Prompts Full Rest Instead of Auto-Stripping Load)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.profile.autoRegLoad = true; // Even with auto-adjust ON, rushed rest must NOT silently strip the bar!
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 92 },
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', cenMult: 1.35, etype: 'RPE', autoSug: null,
        sets: [
          { w: 150, planW: 150, r: 3, planR: 3, e: 6.5, planE: 6.5, dn: true, loggedAt: now - 60000, custom: false },
          { w: 150, planW: 150, r: 3, planR: 3, e: 8.0, planE: 6.5, dn: true, loggedAt: now, custom: false },
          { w: 150, planW: 150, r: 3, planR: 3, e: 6.5, planE: 6.5, dn: false, custom: false }
        ]
      }]
    };
    evalAutoreg(0, 1);
  })();`, sandbox);
  const sug = vm.runInContext("U.activeSession.exercises[0].autoSug", sandbox);
  assert(sug && sug.type === 'rest' && sug.restSec === 60, `Expected rest-aware suggestion for 60s rest, got ${JSON.stringify(sug)}`);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[2].w", sandbox), 150, 'Set 3 weight must NOT be auto-stripped after a rushed 60s rest');
  const cardHtml = vm.runInContext("renderLiveExerciseCard(U.activeSession.exercises[0], 0)", sandbox);
  assert(cardHtml.includes('Keep &amp; Rest') && cardHtml.includes('Trim Anyway'), 'Rest-aware banner must offer Keep & Rest + optional Trim Anyway');
  vm.runInContext("U.activeSession = null; U.profile.autoRegLoad = false;", sandbox);
});

test('v1.17 AI Brain 4: Per-Lift 1-Session Mini-Pivot at Personal TTP Without Resetting Climbing Lifts', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.timeCap = 60;
    U.profile.ttpHistory.deadlift = [3, 3];
    U.profile.ttpHistory.bench = [5, 6];
    U.blockState = { blockNum: 2, weekNum: 3, blockWeeks: 4, weekSessionsDone: 1, cycleMode: 'dynamic', phase: 'peak', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    // Deadlift hits personal TTP (Wk 3) + positive RPE drift; Bench is climbing cleanly and far from its Wk 5-6 TTP
    U.history = [
      { id: 'mp3', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [
          { liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, planW: 190, reps: 2, effort: 8.5, targetRpe: 7.0 }] },
          { liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 95, planW: 95, reps: 1, effort: 7.5, targetRpe: 7.5, top: true }] }
        ] },
      { id: 'mp2', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [
          { liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, planW: 190, reps: 2, effort: 8.0, targetRpe: 7.0 }] },
          { liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 92.5, planW: 92.5, reps: 1, effort: 7.5, targetRpe: 7.5, top: true }] }
        ] },
      { id: 'mp1', date: new Date(now - 10*864e5).toISOString(), bw: 74, unit: 'kg', durationMin: 50, readiness: { status: 'green', score: 92 },
        exercises: [
          { liftId: 'sbd_dl', compKey: 'deadlift', isSbd: true, effortType: 'RPE', sets: [{ weight: 190, planW: 190, reps: 2, effort: 7.0, targetRpe: 7.0 }] },
          { liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 90, planW: 90, reps: 1, effort: 7.5, targetRpe: 7.5, top: true }] }
        ] }
    ];
  })();`, sandbox);

  const dlPivot = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '2', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  const bpClimb = vm.runInContext("evaluateAdaptiveSlot('bench', { liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(dlPivot.coachRule, 'lift_pivot', 'Deadlift at personal TTP Wk 3 + drift should take a 1-session mini-pivot');
  assert.strictEqual(dlPivot.topReps, 0);
  assert.strictEqual(dlPivot.val, 5.5);
  assert.strictEqual(bpClimb.coachRule, null, 'Climbing Bench far from its TTP must remain completely untouched');
  assert.strictEqual(bpClimb.topReps, 1);

  // Guard: once a lift_pivot session is logged, the next session must NOT loop another mini-pivot back-to-back
  vm.runInContext("U.history[0].exercises[0].coachRule = 'lift_pivot';", sandbox);
  const dlAfterPivot = vm.runInContext("evaluateAdaptiveSlot('deadlift', { liftId: 'sbd_dl', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '2', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.notStrictEqual(dlAfterPivot.coachRule, 'lift_pivot', 'Mini-pivot must never loop back-to-back');
  vm.runInContext("U.blockState = defBlockState(U.sbdBaselines, 'guided'); U.profile.ttpHistory = defTtpHistory();", sandbox);
});


test('v1.17.1 Live Exercise Order (⇅ Order), Automatic Off-Order Flagging & Smart AI Handling', () => {
  vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.activeSession = {
      dayName: 'Day 2', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, isComp: true, compKey: 'bench', muscle: 'Chest', cenMult: 1.0, origIdx: 0, offOrder: false, offOrderManual: null, offOrderSug: null, etype: 'RPE', sets: [{ w: 80, planW: 80, r: 3, planR: 3, e: 7.0, planE: 7.0, dn: false, custom: false }] },
        { liftId: 'ex_c1', name: 'Elbow-Padded Pec Deck', isSbd: false, isComp: false, muscle: 'Chest', cenMult: 0.75, origIdx: 1, offOrder: false, etype: 'RIR', sets: [{ w: 60, planW: 60, r: 8, planR: 8, e: 1.0, planE: 1.0, dn: false, custom: false }] }
      ]
    };
    // Move Comp Bench down behind Pec Deck -> automatically flags Off-Order & offers optional -2.5% ease
    mvLiveEx(0, 1);
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].liftId", sandbox), 'sbd_bp');
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[1].offOrder", sandbox), true, 'Moving comp lift down must auto-flag Off-Order');
  assert(vm.runInContext("U.activeSession.exercises[1].offOrderSug && U.activeSession.exercises[1].offOrderSug.newW < 80", sandbox), 'Synergistic lift ahead of Off-Order comp lift must offer optional -2.5% ease');

  // Moving Comp Bench back to position 0 clears Off-Order & banner automatically
  vm.runInContext("mvLiveEx(1, -1);", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].offOrder", sandbox), false);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].offOrderSug", sandbox), null);
  vm.runInContext("U.activeSession = null;", sandbox);

  // AI Anchor & RPE Bias: On-target Off-Order PR counts at full value, while sluggish Off-Order dip is noise-filtered!
  vm.runInContext(`(() => {
    const now = Date.now();
    U.sbdBaselines.bench = 90;
    U.sbdBaselines.updatedAt = { bench: now - 30*864e5 };
    U.history = [
      { id: 'oo_dip', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, offOrder: true, effortType: 'RPE', sets: [{ weight: 80, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }] },
      { id: 'oo_cln', date: new Date(now - 5*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, offOrder: false, effortType: 'RPE', sets: [{ weight: 92.5, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }] }
    ];
  })();`, sandbox);
  const bpDipAnc = vm.runInContext("lastSessionCompE1RM('bench', U)", sandbox);
  assert.strictEqual(bpDipAnc.filtered, true, 'Sluggish Off-Order dip must be noise-filtered');
  assert(bpDipAnc.val >= 97.5, `Off-Order dip must stay anchored near clean 100kg (>=97.5kg), got ${bpDipAnc.val}`);

  // On-target / PR Off-Order session updates immediately at full value
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift({
      id: 'oo_pr', date: new Date(now - 1000).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, offOrder: true, effortType: 'RPE', sets: [{ weight: 97.5, reps: 1, effort: 8.0, equipTag: 'raw', ctxTag: null }] }]
    });
  })();`, sandbox);
  const bpPrAnc = vm.runInContext("lastSessionCompE1RM('bench', U)", sandbox);
  assert.strictEqual(bpPrAnc.filtered, false, 'On-target Off-Order PR must count in full with zero penalty');
  assert(bpPrAnc.val >= 105, `Expected fresh Off-Order PR anchor ~105kg, got ${bpPrAnc.val}`);
});

test('v1.17.1 Retroactive Logged Session Reordering & Off-Order Toggle in Session History', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [{
      id: 'h_ord1', date: new Date(now - 3600000).toISOString(), dayName: 'Day 2', blockTag: 'Block 1', unit: 'kg', bw: 74, totalSets: 2,
      exercises: [
        { liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, isComp: true, compKey: 'bench', offOrder: false, effortType: 'RPE', sets: [{ weight: 80, reps: 3, effort: 7.0, e1rm: 95 }] },
        { liftId: 'ex_b1', name: 'Recline DB Curl', isSbd: false, isComp: false, effortType: 'RIR', sets: [{ weight: 14, reps: 8, effort: 1.0, e1rm: 18 }] }
      ]
    }];
    mvHistEx('h_ord1', 0, 1);
    togHistOffOrder('h_ord1', 1);
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.history[0].exercises[0].liftId", sandbox), 'ex_b1');
  assert.strictEqual(vm.runInContext("U.history[0].exercises[1].liftId", sandbox), 'sbd_bp');
  assert.strictEqual(vm.runInContext("U.history[0].exercises[1].offOrder", sandbox), true);
});

test('v1.17.1 Full-Stack Machine Mode A: Higher Rep Range Strictly Capped at 10 Reps Max', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.exConfig = { ex_q4: { loadType: 'pin', pinUnit: 'kg', pinStep: 5, maxStack: 100, fullStackMode: 'reps' } };
    // 1) Hit 100kg x 6 cleanly on a 4-6 range at full stack -> climbs to 7 reps instead of impossible 105kg
    U.history = [{
      id: 'fs1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', unit: 'kg', loadType: 'pin', effortType: 'RIR', sets: [{ weight: 100, reps: 6, effort: 1.0, targetRpe: 9.0 }] }]
    }];
  })();`, sandbox);
  const fsClimb = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q4', sets: 1, repRange: '4-6', effortType: 'RIR', effort: 1 }, findEx('ex_q4'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(fsClimb.rows[0].w, 100, 'Must stay locked at maxStack 100kg');
  assert.strictEqual(fsClimb.rows[0].r, 7, 'Must climb reps 6 -> 7 toward 10-rep cap');
  assert.strictEqual(fsClimb.ddpAction, 'full_stack_rep');

  // 2) Hit 100kg x 10 cleanly -> caps strictly at 10 (NEVER 11..20!) and nudges to Gym Pin + Plate or L/R
  vm.runInContext("U.history[0].exercises[0].sets[0].reps = 10;", sandbox);
  const fsCap = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q4', sets: 1, repRange: '4-6', effortType: 'RIR', effort: 1 }, findEx('ex_q4'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(fsCap.rows[0].w, 100);
  assert.strictEqual(fsCap.rows[0].r, 10, 'Full-stack rep mode must NEVER exceed 10 reps');
  assert.strictEqual(fsCap.ddpAction, 'full_stack_cap');
  assert(fsCap.ddpNote && fsCap.ddpNote.includes('Gym Pin'), `Expected Gym Pin nudge at 10 reps, got ${fsCap.ddpNote}`);
});

test('v1.17.1 Full-Stack Machine Mode B: Gym Pin + KG Plate on Mixed-Unit LB Stack, DDP Bump & Live Stepper Transitions', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    // 200 lb commercial stack + 2.5 kg Gym Pin plates!
    U.exConfig = { ex_l1: { loadType: 'pin', pinUnit: 'lb', pinStep: 10, maxStack: 200, fullStackMode: 'gympin', gymPinUnit: 'kg', gymPinStep: 2.5 } };
    U.history = [{
      id: 'gp1', date: new Date(now - 3*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'ex_l1', name: 'Wide-Grip Lat Pulldown', unit: 'lb', loadType: 'pin', effortType: 'RIR', sets: [{ weight: 200, pinAdd: 0, reps: 8, effort: 1.0, targetRpe: 9.0 }] }]
    }];
  })();`, sandbox);

  // 1) Hit full 200lb stack x 8 on 6-8 range -> DDP bumps via Gym Pin +2.5kg (~205.51lb total) & resets to 6 reps
  const gpDdp = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_l1', sets: 1, repRange: '6-8', effortType: 'RIR', effort: 1 }, findEx('ex_l1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(gpDdp.ddpAction, 'gympin_bump');
  assert.strictEqual(gpDdp.rows[0].pinAdd, 2.5);
  assert.strictEqual(gpDdp.rows[0].r, 6);
  assert(gpDdp.rows[0].w > 205 && gpDdp.rows[0].w < 206, `Expected 200lb + 2.5kg ~= 205.51lb, got ${gpDdp.rows[0].w}`);
  assert(gpDdp.ddpNote && gpDdp.ddpNote.includes('200lb + 2.5kg'), `Expected mixed-unit Gym Pin note, got ${gpDdp.ddpNote}`);

  // 2) Live Gym Pin stepper: stepping + adds 2.5kg plate; stepping - from 0 drops back below full stack (190lb)
  vm.runInContext(`(() => {
    U.activeSession = {
      dayName: 'Day 1', block: 'Block 1', bw: 74, readiness: { status: 'green', score: 92 },
      exercises: [{
        liftId: 'ex_l1', name: 'Wide-Grip Lat Pulldown', isSbd: false, isComp: false, usesBW: false, unit: 'lb', loadType: 'pin', etype: 'RIR',
        sets: [{ w: 200, pinAdd: 0, planW: 200, r: 6, planR: 6, e: 1.0, planE: 1.0, dn: false, custom: false }]
      }]
    };
    stpS(0, 0, 'pinAdd', 2.5);
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].pinAdd", sandbox), 2.5);
  const gpCard = vm.runInContext("renderLiveExerciseCard(U.activeSession.exercises[0], 0)", sandbox);
  assert(gpCard.includes('Gym Pin (+kg)') && gpCard.includes('Pin+KG'), 'Live card must show Gym Pin (+kg) stepper and Pin+KG badge');
  vm.runInContext("stpS(0, 0, 'pinAdd', -2.5); stpS(0, 0, 'pinAdd', -2.5);", sandbox);
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].w", sandbox), 190, 'Stepping below +0 Gym Pin drops cleanly back to 190lb stack');
  assert.strictEqual(vm.runInContext("U.activeSession.exercises[0].sets[0].pinAdd", sandbox), null);
  vm.runInContext("U.activeSession = null; U.exConfig = {};", sandbox);
});


test('v1.18 New Gym / Fresh Start: Resets to Block 1 Wk 1 Day 1, Isolates Machine/Cable Era & Preserves Barbell/History', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.profile.sbdMode = 'auto';
    U.profile.gymResetAt = null;
    U.profile.cycleResetAt = null;
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [], items: [] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [] },
      { id: 'd3', name: 'Day 3', sbdSlots: [], items: [] }
    ];
    U.schedule = { [dateKey()]: 'd2' };
    U.blockState = { blockNum: 4, weekNum: 3, blockWeeks: 4, weekSessionsDone: 2, cycleMode: 'dynamic', phase: 'peak', peakWeekByLift: {}, peakSysByLift: {}, liftTools: {}, startBaselines: {} };
    U.exConfig = { ex_q4: { loadType: 'pin', pinUnit: 'lb', pinStep: 10, maxStack: 200, resProfile: 'shortened' }, sbd_sq: {} };
    U.exNotes = { ex_q4: 'Seat 4 · Pin 3', sbd_sq: 'Rack height 11' };
    U.history = [{
      id: 'old_gym1', date: new Date(now - 2*864e5).toISOString(), dayId: 'd2', dayName: 'Day 2', bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, e1rm: 200 }] },
        { liftId: 'ex_q4', name: 'Leg Extension', unit: 'lb', loadType: 'pin', effortType: 'RIR', sets: [{ weight: 180, reps: 10, effort: 1.0, e1rm: 250 }] }
      ]
    }];
    applyNewGymReset({ machineEra: true, clearPinCfg: true, clearNotes: true, resetBaselines: false, clearHistory: false });
  })();`, sandbox);

  assert.strictEqual(vm.runInContext("U.blockState.blockNum", sandbox), 1);
  assert.strictEqual(vm.runInContext("U.blockState.weekNum", sandbox), 1);
  assert.strictEqual(vm.runInContext("U.blockState.weekSessionsDone", sandbox), 0);
  assert.strictEqual(vm.runInContext("pickAutoDay().id", sandbox), 'd1', 'Day 1 must be immediately Up Next after Fresh Start');

  assert.strictEqual(vm.runInContext("U.history.length", sandbox), 1, 'Lifetime workout history stays intact');
  assert.strictEqual(vm.runInContext("lastLog('ex_q4')", sandbox), null, 'Old-gym Leg Extension must not seed new-gym Last Time');
  assert.strictEqual(vm.runInContext("histBestE1RM('ex_q4')", sandbox), null, 'Old-gym machine PR must not block new-gym PRs');
  assert.strictEqual(vm.runInContext("analyzeAccessoryHistory('ex_q4', 'kg', U).count", sandbox), 0, 'Old-gym machine logs excluded from new-gym DDP');
  assert.strictEqual(vm.runInContext("lastLog('sbd_sq').best.weight", sandbox), 185, 'Barbell Squat history transfers cleanly across gyms');
  assert.strictEqual(vm.runInContext("U.exConfig.ex_q4.maxStack", sandbox), undefined, 'Old gym pin/maxStack config cleared');
  assert.strictEqual(vm.runInContext("U.exConfig.ex_q4.resProfile", sandbox), 'shortened', 'Resistance profile choice preserved');
  assert.strictEqual(vm.runInContext("U.exNotes.ex_q4", sandbox), undefined, 'Old machine seat note cleared');
  assert.strictEqual(vm.runInContext("U.exNotes.sbd_sq", sandbox), 'Rack height 11', 'Barbell setup cue preserved');

  // New-gym session summary PR detection ignores pre-reset machine stack (250 e1RM) while keeping Barbell PR history intact
  const newGymSum = vm.runInContext(`summarizeSession({
    id: 'new_gym_s1', date: new Date(Date.now() + 1000).toISOString(), bw: 74, unit: 'kg', totalSets: 2,
    exercises: [
      { liftId: 'ex_q4', name: 'Leg Extension', unit: 'kg', loadType: 'pin', effortType: 'RIR', sets: [{ weight: 60, reps: 10, effort: 1.0, e1rm: 82 }] },
      { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 170, reps: 1, effort: 8.0, e1rm: 185 }] }
    ]
  }, U)`, sandbox);
  assert(!newGymSum.prLifts.includes('Comp Squat'), 'Old Barbell Squat 200 e1RM transfers across gyms so 185 is not a PR');
  assert(!newGymSum.prLifts.includes('Leg Extension'), 'First new-gym machine session establishes fresh baseline without pre-reset collision');

  // Active-session safety guard: openNewGymResetM() refuses to open while a workout is live
  vm.runInContext("U.activeSession = { dayName: 'Day 1', exercises: [] }; openNewGymResetM();", sandbox);
  assert.strictEqual(vm.runInContext("U.profile.cycleResetAt > 0", sandbox), true);
  vm.runInContext("U.activeSession = null; U.profile.gymResetAt = null; U.profile.cycleResetAt = null;", sandbox);
});

test('v1.18 AI Brain 1: Time-Scaled Detraining Decay (14d / 28d / 56d+) & Fast Muscle-Memory Rebound', () => {
  assert.strictEqual(vm.runInContext("computeDetrainingFactor(10).active", sandbox), false);
  assert.strictEqual(vm.runInContext("computeDetrainingFactor(20).factor", sandbox), 0.96);
  assert.strictEqual(vm.runInContext("computeDetrainingFactor(35).factor", sandbox), 0.92);
  assert.strictEqual(vm.runInContext("computeDetrainingFactor(70).factor", sandbox), 0.88);

  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.sbdBaselines.squat = 160;
    U.sbdBaselines.updatedAt = { squat: now - 90*864e5 };
    U.history = [{
      id: 'dt_old', date: new Date(now - 35*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [
        { liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 185, reps: 1, effort: 8.0, equipTag: 'raw' }] },
        { liftId: 'ex_q1', name: 'Hack Squat', unit: 'kg', loadType: 'plate', effortType: 'RIR', sets: [{ weight: 100, reps: 8, effort: 1.0, targetRpe: 9.0 }] }
      ]
    }];
  })();`, sandbox);
  const dtAnc = vm.runInContext("lastSessionCompE1RM('squat', U)", sandbox);
  assert.strictEqual(dtAnc.detrain.tier, 'mod');
  assert(dtAnc.val >= 180 && dtAnc.val <= 187.5, `Expected 35d detrained anchor ~185kg (-8% from 200kg), got ${dtAnc.val}`);
  const dtSlot = vm.runInContext("evaluateAdaptiveSlot('squat', { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false)", sandbox);
  assert.strictEqual(dtSlot.coachRule, 'detrain_ramp');
  assert.strictEqual(dtSlot.topReps, 0, '35d layoff comeback must drop heavy top single for submax intro');
  assert.strictEqual(dtSlot.val, 6.0);
  const dtAcc = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_q1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_q1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(dtAcc.rows[0].w, 95, '35d layoff eases accessory load -5% (100 -> 95kg)');
  assert.strictEqual(dtAcc.rows[0].e, 2, '35d layoff adds +1 RIR cushion');

  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift({
      id: 'dt_rebound', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 180, reps: 1, effort: 8.0, equipTag: 'raw' }] }]
    });
  })();`, sandbox);
  const rebAnc = vm.runInContext("lastSessionCompE1RM('squat', U)", sandbox);
  assert.strictEqual(rebAnc.detrain.active, false);
  assert(rebAnc.val >= 192.5 && rebAnc.val <= 197.5, `Expected instant comeback rebound to ~195kg, got ${rebAnc.val}`);
});

test('v1.18 AI Brain 2: Personal Readiness Baseline Calibration (6h Normal Sleeper Stays Green, 8.5h Sleeper Dropping to 6.5h Deducts)', () => {
  vm.runInContext("U.history = []; U.profile.sysSens = 1.0; state.ci = { sleep: 6.0, fatigue: 2, energy: 4, time: 60, bw: 74, joints: {} };", sandbox);
  assert.strictEqual(vm.runInContext("learnPersonalReadinessBaseline(U).ready", sandbox), false);
  assert(vm.runInContext("evalReadiness().score", sandbox) < 95, 'Cold-start 6.0h sleep still deducts under textbook default');

  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = Array.from({ length: 10 }, (_, i) => ({
      id: 'ps_' + i, date: new Date(now - (i + 1)*3*864e5).toISOString(), bw: 74, unit: 'kg', totalSets: 5,
      readiness: { status: 'green', score: 90, ci: { sleep: 6.0, fatigue: 2, energy: 4 } },
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 90, reps: 3, effort: 7.0, targetRpe: 7.0 }] }]
    }));
    state.ci = { sleep: 6.0, fatigue: 2, energy: 4, time: 60, bw: 74, joints: {} };
  })();`, sandbox);
  const p6 = vm.runInContext("learnPersonalReadinessBaseline(U)", sandbox);
  assert.strictEqual(p6.ready, true);
  assert.strictEqual(p6.baseSleep, 6.0);
  assert.strictEqual(vm.runInContext("evalReadiness().score", sandbox), 100, 'Calibrated 6.0h sleeper must score 100 at their normal 6.0h sleep');

  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = Array.from({ length: 10 }, (_, i) => ({
      id: 'p85_' + i, date: new Date(now - (i + 1)*3*864e5).toISOString(), bw: 74, unit: 'kg', totalSets: 5,
      readiness: { status: 'green', score: 96, ci: { sleep: 8.5, fatigue: 2, energy: 4 } },
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [{ weight: 90, reps: 3, effort: 7.0, targetRpe: 7.0 }] }]
    }));
    state.ci = { sleep: 6.5, fatigue: 2, energy: 4, time: 60, bw: 74, joints: {} };
  })();`, sandbox);
  const r85Drop = vm.runInContext("evalReadiness()", sandbox);
  assert(r85Drop.score <= 80, `8.5h sleeper dropping to 6.5h (-2.0h) must deduct readiness, got ${r85Drop.score}`);
  assert(r85Drop.why.some(w => w.includes('8.5h norm')), `Expected personal norm reference in why, got ${JSON.stringify(r85Drop.why)}`);
  vm.runInContext("state.ci = { sleep: 7.0, fatigue: 2, energy: 4, time: 60, bw: 74, joints: {} };", sandbox);
});

test('v1.18 AI Brain 3: Unilateral L/R Asymmetry Detection Holds Load & Cues Lagging Side First', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.exConfig = {};
    U.history = [
      { id: 'lr2', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', unilateral: true, sets: [
          { weight: 14, reps: 10, effort: 1.0, side: 'L' },
          { weight: 14, reps: 8, effort: 1.0, side: 'R' }
        ] }] },
      { id: 'lr1', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', unilateral: true, sets: [
          { weight: 14, reps: 10, effort: 1.0, side: 'L' },
          { weight: 14, reps: 8, effort: 1.0, side: 'R' }
        ] }] }
    ];
  })();`, sandbox);
  const aH = vm.runInContext("analyzeAccessoryHistory('ex_b1', 'kg', U)", sandbox);
  assert.strictEqual(aH.asymmetry.active, true);
  assert.strictEqual(aH.asymmetry.lagSide, 'R');
  const ddpSym = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_b1', sets: 1, repRange: '6-8', effortType: 'RIR', effort: 1, unilateral: true }, findEx('ex_b1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert.strictEqual(ddpSym.ddpAction, 'lr_symmetry');
  assert.strictEqual(ddpSym.rows[0].w, 14, 'Must hold 14kg load instead of bumping while Right side lags by 2 reps');
  assert(ddpSym.ddpNote && ddpSym.ddpNote.includes('Start with Right'), `Expected lagging-side coaching cue, got ${ddpSym.ddpNote}`);
  const sSum = vm.runInContext("summarizeSession(U.history[0], U)", sandbox);
  assert(sSum.tips.some(t => t.includes('L/R gap') && t.includes('Right')), `Expected L/R gap tip in Session Summary, got ${JSON.stringify(sSum.tips)}`);
});

test('v1.18 AI Brain 4A: Effort-First Accessory Progress Recognizes Sub-Rep RIR Gains & Prevents False 14d Stalls', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.coachStyle = 'guided';
    U.exConfig = {};
    U.history = [
      { id: 'ef3', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', sets: [{ weight: 16, reps: 8, effort: 1.5, targetRpe: 9.0 }] }] },
      { id: 'ef2', date: new Date(now - 9*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', sets: [{ weight: 16, reps: 8, effort: 1.0, targetRpe: 9.0 }] }] },
      { id: 'ef1', date: new Date(now - 18*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', sets: [{ weight: 16, reps: 8, effort: 0.5, targetRpe: 9.0 }] }] }
    ];
  })();`, sandbox);
  const efH = vm.runInContext("analyzeAccessoryHistory('ex_b1', 'kg', U)", sandbox);
  assert.strictEqual(efH.effortImproved, true, '16kgx8 getting +1.0 RIR easier must register as effortImproved');
  assert.strictEqual(efH.effortGainRir, 1.0);
  assert.strictEqual(efH.stalled, false, '3 sessions over 16d with improving RIR must NOT be flagged as stalled');
  const efDdp = vm.runInContext("computeAccessoryTargets({ liftId: 'ex_b1', sets: 1, repRange: '6-10', effortType: 'RIR', effort: 1 }, findEx('ex_b1'), { status: 'green', score: 92 }, 74, U)", sandbox);
  assert(efDdp.ddpNote && efDdp.ddpNote.includes('Feeling easier (+1 RIR)'), `Expected effort-first progress note, got ${efDdp.ddpNote}`);

  vm.runInContext(`(() => {
    const now = Date.now();
    U.history = [2, 9, 16, 24, 32].map((d, i) => ({
      id: 'st_' + i, date: new Date(now - d*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'ex_b1', name: 'Recline DB Curl', unit: 'kg', effortType: 'RIR', sets: [{ weight: 16, reps: 8, effort: 1.0, targetRpe: 9.0 }] }]
    }));
  })();`, sandbox);
  const stH = vm.runInContext("analyzeAccessoryHistory('ex_b1', 'kg', U)", sandbox);
  assert.strictEqual(stH.effortImproved, false);
  assert.strictEqual(stH.stalled, true, '5 flat exposures over 30d with zero RIR gain triggers informational stall');
});

test('v1.18 AI Brain 4B: Post-Flare Joint Ramp-Back Guard (1-Session Bridge After >=5.0 Flare, Clears After Clean Bridge)', () => {
  vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'guided';
    U.profile.sbdMode = 'auto';
    U.profile.ramadanMode = 'off';
    state.sesCtx = { reEntry: false, lowStrain: false, guestGym: false };
    U.history = [{
      id: 'jf_1', date: new Date(now - 4*864e5).toISOString(), bw: 74, unit: 'kg',
      readiness: { status: 'amber', score: 62, ci: { joints: { 'Right Knee': 6.0 } } },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 140, reps: 3, effort: 5.5 }] }]
    }];
  })();`, sandbox);

  const sqBridge = vm.runInContext("adjSlot({ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, false)", sandbox);
  const bpNormal = vm.runInContext("adjSlot({ liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, false, false)", sandbox);
  assert.strictEqual(sqBridge.coachRule, 'joint_ramp', 'Squat must get 1-session post-flare bridge after Right Knee 6.0/10');
  assert.strictEqual(sqBridge.topRpe, 7.0);
  assert.strictEqual(sqBridge.sets, 2);
  assert.strictEqual(bpNormal.coachRule, null, 'Unaffected Bench must stay completely normal');

  const sqOvr = vm.runInContext("adjSlot({ liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.5, progStyle: 'straight' }, { status: 'green', score: 92, cappedPatterns: new Set() }, true, false)", sandbox);
  assert.strictEqual(sqOvr.coachRule, null);

  vm.runInContext(`(() => {
    const now = Date.now();
    U.history.unshift({
      id: 'jf_bridge', date: new Date(now - 1*864e5).toISOString(), bw: 74, unit: 'kg',
      readiness: { status: 'green', score: 92, ci: { joints: { 'Right Knee': 1.5 } } },
      exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, coachRule: 'joint_ramp', effortType: 'RPE', sets: [{ weight: 150, reps: 1, effort: 7.0 }] }]
    });
  })();`, sandbox);
  assert.strictEqual(vm.runInContext("findRecentJointFlare('squat', U)", sandbox), null, 'Bridge clears immediately after 1 clean session');
});

test('v1.18.1 Fresh-Only Top Sets & Legacy Migration: Normalizes Saved Slots/Levers While Preserving Read-Only History', () => {
  // 1) loadUser() normalizes saved levers.topPos and day sbdSlots.topPos from legacy 'fatigued' -> 'fresh'
  const mig = vm.runInContext(`(() => {
    const legacy = blankUser('leg_u', 'Legacy');
    legacy.sbdPrefs.levers = { topReps: 1, topPos: 'fatigued', progStyle: 'ascending' };
    legacy.days[0].sbdSlots = [{ id: 's1', liftId: 'sbd_bp', topSingle: true, topReps: 1, topPos: 'fatigued', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }];
    localStorage.setItem(K_PFX + 'leg_u', JSON.stringify(legacy));
    const loaded = loadUser('leg_u', 'Legacy');
    localStorage.removeItem(K_PFX + 'leg_u');
    return { leverPos: loaded.sbdPrefs.levers.topPos, slotPos: loaded.days[0].sbdSlots[0].topPos };
  })()`, sandbox);
  assert.strictEqual(mig.leverPos, 'fresh', 'loadUser() must normalize legacy fatigued lever pref to fresh');
  assert.strictEqual(mig.slotPos, 'fresh', 'loadUser() must normalize legacy fatigued comp slot to fresh');

  // 2) setLeverPref ignores attempts to set topPos='fatigued'
  vm.runInContext("setLeverPref('topPos', 'fatigued');", sandbox);
  assert.strictEqual(vm.runInContext("U.sbdPrefs.levers.topPos", sandbox), 'fresh');

  // 3) Read-only historical compatibility: old fatigued single still labels & calculates cleanly
  const histLbl = vm.runInContext("histSetLabel([{ weight: 100, reps: 1, effort: 8.0, top: true, topPos: 'fatigued' }], 0)", sandbox);
  assert.strictEqual(histLbl, 'Fatigued 1×1', 'Legacy history label must remain intact');
  const legAnc = vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.trainMode = 'pl';
    U.history = [{
      id: 'h_fat', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
      exercises: [{ liftId: 'sbd_bp', compKey: 'bench', isSbd: true, effortType: 'RPE', sets: [
        { weight: 96, reps: 1, effort: 8.0, top: true, topPos: 'fatigued', equipTag: 'raw' }
      ] }]
    }];
    return { anc: lastSessionCompE1RM('bench', U), meet: projectMeetAttempts('bench', U) };
  })()`, sandbox);
  assert(legAnc.anc && legAnc.anc.val > 100, `Legacy fatigued single must still compute valid e1RM anchor, got ${JSON.stringify(legAnc.anc)}`);
  assert(legAnc.meet && legAnc.meet.opener > 0, 'projectMeetAttempts() must handle legacy fatigued history cleanly');
});

test('v1.18.1 3-Stage Mixed-Volume Triage: 3->2 Shave Before 1-Set Drop, Low-Priority Drop Before 2->1 Priority Shave', () => {
  vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.sbdPrefs.fastSessions = false;
    U.history = [];
    U.blockHistory = [];
    state.ci.joints = {};
    state.keepAccToday = false;
  })();`, sandbox);

  const mkDay = `({
    id: 'd_mix', name: 'Mixed Day',
    sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
    items: [
      { liftId: 'ex_q4', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, superset: null, pinned: false },
      { liftId: 'ex_h3', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, superset: null, pinned: false },
      { liftId: 'ex_b1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, superset: null, pinned: false },
      { liftId: 'ex_k1', sets: 1, repRange: '10-15', effortType: 'RIR', effort: 1, superset: null, pinned: false }
    ]
  })`;

  // Stage 1: Slight crunch (36m cap) shaves 3-set lifts 3->2 BEFORE dropping any 1-set exercise
  const st1 = vm.runInContext(`(() => {
    U.profile.timeCap = 36;
    const d = ${mkDay};
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 36, false);
  })()`, sandbox);
  const st1Map = Object.fromEntries(Array.from(st1.kept).map(x => [x.liftId, x.sets]));
  assert.strictEqual(st1.kept.length, 4, `Stage 1 must keep all 4 exercises after shaving 3->2, got ${st1.kept.length}`);
  assert.strictEqual(st1Map.ex_h3, 2, 'Lower-priority 3-set lift must shave 3->2 in Stage 1');
  assert.strictEqual(st1Map.ex_q4, 2, 'Second 3-set lift must shave 3->2 in Stage 1 before dropping 1-set lifts');
  assert.strictEqual(st1Map.ex_b1, 1, '1-set Biceps must survive Stage 1');
  assert.strictEqual(st1Map.ex_k1, 1, '1-set Calves must survive Stage 1');

  // Stage 2: Moderate crunch (32m cap) drops lowest-priority 1-set Tier-3 lift BEFORE cutting priority multi-set lifts below 2 sets
  const st2 = vm.runInContext(`(() => {
    U.profile.timeCap = 32;
    const d = ${mkDay};
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 32, false);
  })()`, sandbox);
  const st2Map = Object.fromEntries(Array.from(st2.kept).map(x => [x.liftId, x.sets]));
  assert.strictEqual(st2Map.ex_q4, 2, 'Priority Quads must stay at 2 sets while Stage 2 drops low-priority 1-set lift');
  assert.strictEqual(st2Map.ex_h3, 2, 'Priority Hamstrings must stay at 2 sets while Stage 2 drops low-priority 1-set lift');
  assert.strictEqual(st2.cut.length, 1, `Expected exactly 1 low-priority 1-set cut in Stage 2, got ${st2.cut.length}`);

  // Stage 3: Tight crunch (25m cap) drops both Tier-3 1-set lifts in Stage 2, then shaves surviving priority multi-set lift 2->1
  const st3 = vm.runInContext(`(() => {
    U.profile.timeCap = 25;
    const d = ${mkDay};
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 25, false);
  })()`, sandbox);
  const st3Map = Object.fromEntries(Array.from(st3.kept).map(x => [x.liftId, x.sets]));
  const st3Cut = Array.from(st3.cut).map(x => x.liftId);
  assert(st3Cut.includes('ex_b1') && st3Cut.includes('ex_k1'), 'Stage 2 must drop both Tier-3 1-set lifts before Stage 3');
  assert.strictEqual(st3Map.ex_q4, 2, 'Highest-priority Quads stays at 2 sets');
  assert.strictEqual(st3Map.ex_h3, 1, 'Stage 3 must shave surviving lower-priority multi-set lift 2->1 rather than dropping it');
});

test('v1.18.1 5-Day Staleness Tie-Breaker (+8) & Mild-Amber 1-Set Protection', () => {
  // 1) +8 staleness bonus protects a Tier-3 muscle not trained in >= 5 days over an equal-tier muscle trained 2 days ago
  const scFresh = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_b1'), 'pl', new Set(), { Biceps: { pct: 100, hrsSince: 48 }, 'Calves/Core': { pct: 100, hrsSince: 132 } }, { status: 'green', score: 92 })", sandbox);
  const scStale = vm.runInContext("scoreAccessoryPriority({ pinned: false }, findEx('ex_k1'), 'pl', new Set(), { Biceps: { pct: 100, hrsSince: 48 }, 'Calves/Core': { pct: 100, hrsSince: 132 } }, { status: 'green', score: 92 })", sandbox);
  assert.strictEqual(scStale.isStale, true, 'Muscle at 132h (>=5d) must flag isStale');
  assert.strictEqual(scFresh.isStale, false, 'Muscle at 48h (<5d) must not flag isStale');
  assert.strictEqual(scStale.score - scFresh.score, 8, `Expected +8 staleness bonus, got diff ${scStale.score - scFresh.score}`);

  // End-to-end Stage 2 tie-breaker: Biceps trained 2d ago gets dropped while Calves trained 6d ago is protected!
  const staleRes = vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.timeCap = 32;
    U.sbdPrefs.fastSessions = false;
    U.blockHistory = [];
    state.ci.joints = {};
    U.history = [
      { id: 'st_recent', date: new Date(now - 2*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_b1', muscle: 'Biceps', effortType: 'RIR', sets: [{ weight: 15, reps: 10, effort: 1 }] }] },
      { id: 'st_old', date: new Date(now - 6*864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 },
        exercises: [{ liftId: 'ex_k1', muscle: 'Calves/Core', effortType: 'RIR', sets: [{ weight: 60, reps: 12, effort: 1 }] }] }
    ];
    const d = {
      id: 'd_stale', name: 'Day 1',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
      items: [
        { liftId: 'ex_q4', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_h3', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_b1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1 },
        { liftId: 'ex_k1', sets: 1, repRange: '10-15', effortType: 'RIR', effort: 1 }
      ]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 32, false);
  })()`, sandbox);
  const staleKept = Array.from(staleRes.kept).map(x => x.liftId);
  const staleCut = Array.from(staleRes.cut).map(x => x.liftId);
  assert(staleKept.includes('ex_k1') && staleCut.includes('ex_b1'), `Expected stale Calves (6d) kept and recent Biceps (2d) cut, kept=${JSON.stringify(staleKept)} cut=${JSON.stringify(staleCut)}`);

  // 2) Mild Amber readiness (not Red, not joint-flagged, within time cap) keeps unpinned 1-set low-fatigue isolations intact while trimming excess sets (>=3 -> 2) on multi-set lifts
  const ambRes = vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.timeCap = 60;
    U.history = [];
    state.ci.joints = {};
    const d = {
      id: 'd_amb', name: 'Amber Day',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
      items: [
        { liftId: 'ex_q4', sets: 3, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false },
        { liftId: 'ex_b1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false },
        { liftId: 'ex_k1', sets: 1, repRange: '10-15', effortType: 'RIR', effort: 1, pinned: false }
      ]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'amber', score: 72, cappedPatterns: new Set() }, false, U, false, 60, false);
  })()`, sandbox);
  const ambMap = Object.fromEntries(Array.from(ambRes.kept).map(x => [x.liftId, x.sets]));
  assert.strictEqual(ambRes.cut.length, 0, `Mild Amber within time cap must NOT prune 1-set low-fatigue isolations, got cut=${JSON.stringify(ambRes.cut)}`);
  assert.strictEqual(ambMap.ex_b1, 1, '1-set Biceps stays intact on mild Amber');
  assert.strictEqual(ambMap.ex_k1, 1, '1-set Calves stays intact on mild Amber');
  assert.strictEqual(ambMap.ex_q4, 2, '3-set Leg Extension trims excess sets (3->2) on mild Amber');
});

test('v1.18.1 Personal Accessory Transfer Memory -> Priority Boost (+14 Top Lift / +5 Profile Ahead of Generic Tiers)', () => {
  // 1) Direct score check: +14 for proven top lift match, +5 for matching dominant resistance profile
  const trCheck = vm.runInContext(`(() => {
    const tr = {
      ready: true, bestBlockNum: 2, gainPctPerWeek: 1.4, primeMuscle: 'Quads',
      dominantProfile: 'lengthened',
      topLifts: [{ id: 'ex_a1', name: 'Hip Adductor Machine', exposures: 6, weeklySets: 2.0, rp: 'lengthened' }]
    };
    const baseAd = scoreAccessoryPriority({ pinned: false }, findEx('ex_a1'), 'pl', new Set(['Quads']), {}, { status: 'green', score: 92 }, []);
    const boostedAd = scoreAccessoryPriority({ pinned: false }, findEx('ex_a1'), 'pl', new Set(['Quads']), {}, { status: 'green', score: 92 }, [tr]);
    const baseQ = scoreAccessoryPriority({ pinned: false }, findEx('ex_q1'), 'pl', new Set(['Quads']), {}, { status: 'green', score: 92 }, []);
    const profQ = scoreAccessoryPriority({ pinned: false }, findEx('ex_q1'), 'pl', new Set(['Quads']), {}, { status: 'green', score: 92 }, [tr]);
    return { liftDelta: boostedAd.score - baseAd.score, profDelta: profQ.score - baseQ.score, liftBoost: boostedAd.transferBoost, profBoost: profQ.transferBoost };
  })()`, sandbox);
  assert.strictEqual(trCheck.liftDelta, 14, `Expected +14 top-lift transfer boost, got ${trCheck.liftDelta}`);
  assert.strictEqual(trCheck.profDelta, 5, `Expected +5 dominant-profile transfer boost, got ${trCheck.profDelta}`);

  // 2) End-to-end evaluateAutoAccessories(): 2 qualifying blocks prove Tier-2 Hip Adductor (ex_a1, 1 set) drove best Squat gains
  //    -> under tight time budget, proven 1-set ex_a1 beats generic Tier-1 ex_h2 (1 set) and is protected!
  const trTriage = vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.profile.coachStyle = 'full';
    U.profile.fullAutoAcc = 'ai';
    U.profile.timeCap = 24;
    U.sbdPrefs.fastSessions = false;
    U.history = [];
    state.ci.joints = {};
    U.blockHistory = [
      {
        blockNum: 1, weeks: 4,
        lifts: { squat: { qualifying: true, score: 1.2, gainPctPerWeek: 0.4 } },
        accProfile: { Quads: { weeklySets: 4, dominantProfile: 'shortened', topLifts: [{ id: 'ex_q4', name: 'Leg Extension', exposures: 4, weeklySets: 4, rp: 'shortened' }] } }
      },
      {
        blockNum: 2, weeks: 4,
        lifts: { squat: { qualifying: true, score: 3.8, gainPctPerWeek: 1.3 } },
        accProfile: { Quads: { weeklySets: 2, dominantProfile: 'lengthened', topLifts: [{ id: 'ex_a1', name: 'Hip Adductor Machine', exposures: 4, weeklySets: 2, rp: 'lengthened' }] } }
      }
    ];
    const d = {
      id: 'd_tr', name: 'Squat Day',
      sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 6.0, rest: 120 }],
      items: [
        { liftId: 'ex_q4', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false }, // Tier 1 Quads (synHit -> ~57)
        { liftId: 'ex_h2', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false }, // Generic Tier 1 Hamstrings (~45)
        { liftId: 'ex_a1', sets: 1, repRange: '8-12', effortType: 'RIR', effort: 1, pinned: false }  // Tier 2 Adductors +14 proven transfer (~47 > 45!)
      ]
    };
    return evaluateAutoAccessories(d, d.sbdSlots, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false, 24, false);
  })()`, sandbox);
  const trKept = Array.from(trTriage.kept).map(x => x.liftId);
  const trCut = Array.from(trTriage.cut).map(x => x.liftId);
  assert(trKept.includes('ex_a1'), `Proven transfer lift ex_a1 must be protected ahead of generic Tier-1 ex_h2, kept=${JSON.stringify(trKept)}`);
  assert(trCut.includes('ex_h2'), `Generic Tier-1 ex_h2 must be cut before proven transfer lift ex_a1, cut=${JSON.stringify(trCut)}`);
  vm.runInContext("U.blockHistory = [];", sandbox);
});

test('v1.19 Low-RPE (<5 / <=6) Reliability Guard, Warm-Up Speed Feel & lift_pivot Audit', () => {
  const rel = vm.runInContext(`({
    r45: rpeReliabilityInfo(4.5),
    r55: rpeReliabilityInfo(5.5),
    r60: rpeReliabilityInfo(6.0),
    r75: rpeReliabilityInfo(7.5)
  })`, sandbox);
  assert.strictEqual(rel.r45.reliable, false);
  assert.strictEqual(rel.r45.weight, 0);
  assert.strictEqual(rel.r55.lowPrecision, true);
  assert.strictEqual(rel.r55.weight, 0.35);
  assert.strictEqual(rel.r60.lowPrecision, true);
  assert.strictEqual(rel.r75.lowPrecision, false);
  assert.strictEqual(rel.r75.weight, 1.0);

  // < RPE 5 sets excluded from lastSessionCompE1RM, computeLiftRpeBias, and evalAutoreg trims
  const guardRes = vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    U.profile.trainMode = 'pl';
    U.sbdBaselines.squat = 180;
    const now = Date.now();
    U.history = [
      { id: 'lr1', date: new Date(now - 2 * 864e5).toISOString(), dayName: 'Day 1', unit: 'kg', bw: 74, readiness: { status: 'green', score: 92 }, exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', sets: [
          { weight: 100, reps: 5, effort: 4.5, planE: 7.5, e1rm: 260, ctxTag: null, equipTags: [] }
        ] }
      ] },
      { id: 'lr2', date: new Date(now - 5 * 864e5).toISOString(), dayName: 'Day 1', unit: 'kg', bw: 74, readiness: { status: 'green', score: 90 }, exercises: [
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', sets: [
          { weight: 150, reps: 3, effort: 8.0, planE: 8.0, e1rm: 182.5, ctxTag: null, equipTags: [] }
        ] }
      ] }
    ];
    const lastE1 = lastSessionCompE1RM('squat', U);
    const bias = computeLiftRpeBias('squat', U);

    // Light/speed day warm-up feel: fast keeps light load light; heavy allows minor trim
    U.activeSession = {
      id: 's_wf', dayId: 'd1', dayName: 'Speed Day', started: new Date().toISOString(),
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE', warmW: 120, warmFeel: null,
        sets: [
          { w: 120, r: 3, e: 5.5, planW: 120, planR: 3, planE: 5.5, dn: false },
          { w: 120, r: 3, e: 5.5, planW: 120, planR: 3, planE: 5.5, dn: false }
        ]
      }]
    };
    setWarmFeel(0, 'fast');
    const fastW = U.activeSession.exercises[0].sets[0].w;
    const fastSug = U.activeSession.exercises[0].autoSug;
    setWarmFeel(0, 'heavy');
    const heavySug = U.activeSession.exercises[0].autoSug;

    // evalAutoreg ignores < RPE 5 unreliable overshoot/undershoot
    U.activeSession.exercises[0].autoSug = null;
    U.activeSession.exercises[0].sets[0] = { w: 100, r: 3, e: 4.5, planW: 100, planR: 3, planE: 7.5, dn: true };
    evalAutoreg(0, 0);
    const autoLow = U.activeSession.exercises[0].autoSug;
    U.activeSession = null;

    // lift_pivot uses submax % + crisp/easy feel cues while keeping topReps:0, val:5.5 & anti-loop
    U.profile.coachStyle = 'full';
    U.profile.sbdMode = 'auto';
    U.profile.ttpHistory = { squat: [3, 3], bench: [], deadlift: [], muscleup: [], pullup: [], dip: [] };
    U.blockState = { ...defBlockState(U.sbdBaselines, 'full'), blockNum: 2, weekNum: 3, blockWeeks: 4, phase: 'peak' };
    U.history = [
      { id: 'pv3', date: new Date(now - 2 * 864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 155, planW: 155, reps: 3, effort: 8.5, targetRpe: 7.0 }] }] },
      { id: 'pv2', date: new Date(now - 6 * 864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 155, planW: 155, reps: 3, effort: 8.0, targetRpe: 7.0 }] }] },
      { id: 'pv1', date: new Date(now - 10 * 864e5).toISOString(), bw: 74, unit: 'kg', readiness: { status: 'green', score: 92 }, exercises: [{ liftId: 'sbd_sq', compKey: 'squat', isSbd: true, effortType: 'RPE', sets: [{ weight: 155, planW: 155, reps: 3, effort: 7.0, targetRpe: 7.0 }] }] }
    ];
    const pivSlot = { liftId: 'sbd_sq', topSingle: true, topReps: 1, topPos: 'fresh', topRpe: 8.0, sets: 3, reps: '3', mode: 'RPE', val: 7.0, progStyle: 'straight' };
    const pivAd = evaluateAdaptiveSlot('squat', pivSlot, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false);
    const pivTxt = fmtSlot(pivAd);
    U.history[0].exercises[0].coachRule = 'lift_pivot';
    const noLoopAd = evaluateAdaptiveSlot('squat', pivSlot, { status: 'green', score: 92, cappedPatterns: new Set() }, false, U, false);
    U.profile.ttpHistory = defTtpHistory();
    U.blockState = defBlockState(U.sbdBaselines, 'guided');
    return { lastE1, bias, fastW, fastSug, heavySug, autoLow, pivAd, pivTxt, noLoopRule: noLoopAd.coachRule };
  })()`, sandbox);

  assert(guardRes.lastE1 && guardRes.lastE1.val < 200, `< RPE 5 inflated e1RM (260) must be excluded, got ${JSON.stringify(guardRes.lastE1)}`);
  assert.strictEqual(guardRes.bias.samples, 1, '< RPE 5 set must be excluded from RPE bias samples');
  assert.strictEqual(guardRes.fastW, 120, 'Fast warm-up feel on <=6.0 light day must keep light load unchanged');
  assert.strictEqual(guardRes.fastSug, null, 'Fast warm-up feel on <=6.0 light day must not suggest a load bump');
  assert(guardRes.heavySug && guardRes.heavySug.type === 'drop' && guardRes.heavySug.newW < 120, `Heavy warm-up feel on <=6.0 day should suggest minor trim, got ${JSON.stringify(guardRes.heavySug)}`);
  assert.strictEqual(guardRes.autoLow, null, 'evalAutoreg must ignore unreliable < RPE 5 set');
  assert.strictEqual(guardRes.pivAd.coachRule, 'lift_pivot');
  assert.strictEqual(guardRes.pivAd.topReps, 0);
  assert.strictEqual(guardRes.pivAd.val, 5.5);
  assert(guardRes.pivAd.pivotPct >= 65 && guardRes.pivAd.pivotPct <= 82, `lift_pivot should include explicit submax %1RM guidance, got ${guardRes.pivAd.pivotPct}`);
  assert(guardRes.pivTxt.includes('% 1RM') && guardRes.pivTxt.includes('crisp/easy feel'), `fmtSlot on lift_pivot should show % 1RM crisp/easy feel cue, got ${guardRes.pivTxt}`);
  assert.notStrictEqual(guardRes.noLoopRule, 'lift_pivot', 'lift_pivot anti-loop guard must remain intact');
});

test('v1.19 Sticking-Point Diagnostics Merged Into Tech Breakdown & Zero Isometrics', () => {
  const sp = vm.runInContext(`(() => {
    const allIds = new Set(BASE_EX.map(e => e.id));
    const legacyIds = new Set(LEGACY_EX_TUPLES.map(t => t[0]));
    const mappedIds = [];
    Object.values(FAULT_VAR_MAP).forEach(m => Object.values(m).forEach(arr => (Array.isArray(arr) ? arr : [arr]).forEach(id => mappedIds.push(id))));
    const allValidMapped = mappedIds.length > 0 && mappedIds.every(id => allIds.has(id) && !legacyIds.has(id));
    const isoRe = /isometric|overcoming|yielding|iso\s*hold/i;
    const anyIso = BASE_EX.some(e => isoRe.test(e.name))
      || Object.values(SBD_VAR_POOL).flat().some(id => isoRe.test(findEx(id)?.name || ''));
    const diag = diagnoseStickingPointCauses('squat', 'mid', {
      count: 4, spanDays: 14, avgEffError: 0.7, grindRate: 0.5, techRate: 0.6, topFault: 'mid',
      faultCounts: { mid: 2 }, consecOvershoot: 1
    }, U);
    const sqFaultKeys = (LIFT_TECH_FAULTS.squat || []).map(x => x[0]);
    const dlFaultKeys = (LIFT_TECH_FAULTS.deadlift || []).map(x => x[0]);
    return { allValidMapped, anyIso, diag, sqFaultKeys, dlFaultKeys, mappedMid: FAULT_VAR_MAP.squat?.mid || [], mappedKnee: FAULT_VAR_MAP.deadlift?.knee || [] };
  })()`, sandbox);
  assert.strictEqual(sp.allValidMapped, true, 'All sticking-point fault mappings must point to active catalog IDs with zero LEGACY_EX_TUPLES overlap');
  assert.strictEqual(sp.anyIso, false, 'Zero isometric exercises allowed anywhere in catalog or variations');
  assert(sp.sqFaultKeys.includes('mid') && sp.mappedMid.includes('sbd_psq'), 'Squat mid-ascent sticking point must merge into Tech sub-tags and map to existing Squat variation');
  assert(sp.dlFaultKeys.includes('knee') && sp.mappedKnee.includes('sbd_pdl'), 'Deadlift at-knee sticking point must merge into Tech sub-tags and map to existing Deadlift variation');
  assert(sp.diag && sp.diag.checks.length >= 3, 'Multifactorial checks must be generated before single-muscle attribution');
  const diagTxt = Array.from(sp.diag.checks).map(c => `${c.factor} ${c.cue}`).join(' ');
  assert(/fatigue/i.test(diagTxt) && /stance|grip|leverage/i.test(diagTxt) && /bracing|bar path/i.test(diagTxt), `Sticking-point diagnostic must inspect fatigue, leverage/stance/grip, and bracing/bar path first, got: ${diagTxt}`);
});

test('v1.19 Dual Stress Index (CS vs PS & CS Balance = CS / Total) & Compounding Fatigue Wiring', () => {
  const si = vm.runInContext(`(() => {
    const heavySes = {
      id: 'si_h', date: new Date().toISOString(),
      exercises: [{
        liftId: 'sbd_sq', isSbd: true, cenMult: 1.35, effortType: 'RPE',
        sets: [
          { weight: 160, reps: 1, effort: 8.0 },
          { weight: 140, reps: 3, effort: 7.0 },
          { weight: 140, reps: 3, effort: 7.0 }
        ]
      }]
    };
    const hypSes = {
      id: 'si_p', date: new Date().toISOString(),
      exercises: [{
        liftId: 'ex_q1', isSbd: false, cenMult: 1.0, effortType: 'RPE',
        sets: [
          { weight: 100, reps: 8, effort: 8.0 },
          { weight: 100, reps: 8, effort: 8.0 },
          { weight: 95, reps: 8, effort: 7.0 },
          { weight: 95, reps: 8, effort: 7.0 }
        ]
      }]
    };
    const h = computeSessionStressIndex(heavySes);
    const p = computeSessionStressIndex(hypSes);
    U.history = [heavySes, hypSes];
    const cf = computeCompoundingFatigue(U);
    return { h, p, cf };
  })()`, sandbox);
  assert(Math.abs(si.h.csBalance - +(si.h.cs / si.h.total).toFixed(3)) < 0.002, 'CS Balance must use Total as denominator (CS / Total)');
  assert(Math.abs(si.p.csBalance - +(si.p.cs / si.p.total).toFixed(3)) < 0.002, 'CS Balance must use Total as denominator (CS / Total)');
  assert(si.h.csBalance > si.p.csBalance, `Heavy low-rep session must have higher CS Balance (${si.h.csBalance}) than higher-rep session (${si.p.csBalance})`);
  assert(si.p.ps > si.h.ps, `Higher-rep session must have higher Peripheral Stress PS (${si.p.ps}) than heavy low-rep session (${si.h.ps})`);
  assert(si.cf.cs7 > 0 && si.cf.ps7 > 0 && si.cf.ts7 > 0 && si.cf.csBalance > 0 && si.cf.csBalance < 1, 'computeCompoundingFatigue must expose cs7, ps7, ts7, and csBalance');
});

test('v1.19 Synergist & Fractional Credit Cleanup (Rule A4 Hamstrings, Upper Back Dedup & Modifier-Aware Grip)', () => {
  const syn = vm.runInContext(`(() => {
    const kneeHipRe = /squat|leg press|lunge|trap bar/i;
    const kneeHipExercises = BASE_EX.filter(e => kneeHipRe.test(e.name));
    const kneeHipHasHam = kneeHipExercises.filter(ex => (getMuscleWeights(ex).Hamstrings || 0) > 0).map(e => e.id);
    const hingeCurlIds = ['ex_h1', 'ex_h2', 'ex_h3', 'ex_h4', 'ex_g1', 'ex_g6'];
    const hingeCurlMissingHam = hingeCurlIds.filter(id => {
      const ex = findEx(id);
      return !ex || (getMuscleWeights(ex).Hamstrings || 0) <= 0;
    });
    const rdfDoubleUb = ['ex_s4', 'ex_s9', 'ex_s10'].filter(id => (getMuscleWeights(findEx(id))['Upper Back'] || 0) > 0);
    const lpdExcessUb = ['ex_l1', 'ex_l2', 'ex_l9'].filter(id => (getMuscleWeights(findEx(id))['Upper Back'] || 0) > 0.25);
    const lpdWideBi = getMuscleWeights(findEx('ex_l1')).Biceps || 0;
    const lpdNeutBi = getMuscleWeights(findEx('ex_l2')).Biceps || 0;
    const lpdUnderBi = getMuscleWeights(findEx('ex_l9')).Biceps || 0;
    U.exConfig = { ...(U.exConfig || {}) };
    U.exConfig.sbd_bp = { gripMod: 'close' };
    const closeW = getMuscleWeights(findEx('sbd_bp'), U);
    U.exConfig.sbd_bp = { gripMod: 'wide' };
    const wideW = getMuscleWeights(findEx('sbd_bp'), U);
    delete U.exConfig.sbd_bp;
    const keenan = findEx('ex_l10');
    const pullover = findEx('ex_l11');
    return { kneeHipCount: kneeHipExercises.length, kneeHipHasHam, hingeCurlMissingHam, rdfDoubleUb, lpdExcessUb, lpdWideBi, lpdNeutBi, lpdUnderBi, closeW, wideW, keenanOk: !!keenan, pulloverOk: !!pullover };
  })()`, sandbox);
  assert(syn.kneeHipCount >= 10, `Expected >= 10 knee+hip presses checked, got ${syn.kneeHipCount}`);
  assert.deepStrictEqual(Array.from(syn.kneeHipHasHam), [], `Rule A4 violation: knee+hip presses must NOT grant Hamstrings credit, found: ${JSON.stringify(syn.kneeHipHasHam)}`);
  assert.deepStrictEqual(Array.from(syn.hingeCurlMissingHam), [], `Hip hinges and leg curls must KEEP Hamstrings credit, missing: ${JSON.stringify(syn.hingeCurlMissingHam)}`);
  assert.deepStrictEqual(Array.from(syn.rdfDoubleUb), [], `Reverse Pec Deck / Rear Delt Fly must not double-count Upper Back, found: ${JSON.stringify(syn.rdfDoubleUb)}`);
  assert.deepStrictEqual(Array.from(syn.lpdExcessUb), [], `Lat Pulldown must trim Upper Back credit to <=0.25 (avoiding blind 0.5 double-count), found: ${JSON.stringify(syn.lpdExcessUb)}`);
  assert(syn.lpdWideBi < syn.lpdNeutBi && syn.lpdNeutBi < syn.lpdUnderBi, `Lat Pulldown should scale Biceps share by grip (${syn.lpdWideBi} < ${syn.lpdNeutBi} < ${syn.lpdUnderBi})`);
  assert(syn.closeW.Triceps > syn.wideW.Triceps, `Close-grip bench should shift more credit to Triceps (${syn.closeW.Triceps}) than wide-grip (${syn.wideW.Triceps})`);
  assert(syn.wideW.Chest >= syn.closeW.Chest, 'Wide-grip bench should keep full Chest credit');
  assert(syn.keenanOk && syn.pulloverOk, 'Keenan Flap and DB Pullover must remain intact');
  assert(!/semg|surface emg/i.test(html), 'App copy must contain zero sEMG-as-hypertrophy claims');
});

test('v1.19 Specificity Separation & Non-Blocking PUOS Split Nudge (Volume-Agnostic)', () => {
  const puos = vm.runInContext(`(() => {
    U.profile.trainMode = 'pl';
    U.days = [
      { id: 'd1', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 5, reps: '3', mode: 'RPE', val: 7.0 }], items: [{ liftId: 'ex_q4', sets: 2, repRange: '8-10', effortType: 'RIR', effort: 1 }] },
      { id: 'd2', name: 'Day 2', sbdSlots: [], items: [{ liftId: 'ex_q1', sets: 1, repRange: '6-8', effortType: 'RIR', effort: 1 }] }
    ];
    const stacked = analyzeCompSpecificityVolume('squat', U);
    const flags = analyzeFreqFlags();
    const daysAfter = U.days[0].sbdSlots[0].sets;
    const accAfter = U.days[1].items[0].sets;

    // Split across 2 days (2x3) clears nudge
    U.days[0].sbdSlots[0].sets = 2;
    U.days[1].sbdSlots = [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 7.5, sets: 2, reps: '3', mode: 'RPE', val: 6.5 }];
    const splitRes = analyzeCompSpecificityVolume('squat', U);
    return { stacked, flags, daysAfter, accAfter, splitRes };
  })()`, sandbox);
  assert.strictEqual(puos.stacked.weeklyDirectCompSets, 6, '1 top + 5 working = 6 direct comp sets');
  assert(puos.stacked.weeklyFractionalAccSets > 0, 'Fractional accessory sets must be tracked separately from direct comp sets');
  assert.strictEqual(puos.stacked.puosNudge.active, true, '6 direct comp sets on 1 day must trigger gentle PUOS split nudge');
  assert.strictEqual(puos.stacked.puosNudge.blocking, false, 'PUOS nudge must be strictly non-blocking');
  assert(puos.stacked.puosNudge.message.includes('~2 direct sets/session') && puos.stacked.puosNudge.message.includes('~11 fractional sets/session'));
  assert.strictEqual(puos.daysAfter, 5, 'PUOS nudge must never mutate user programmed sets');
  assert.strictEqual(puos.accAfter, 1, '1-set accessory lift must remain untouched');
  assert(puos.flags.some(f => f.tone === 'b' && /optional split/i.test(f.txt)), 'PUOS nudge should appear as a calm blue advisory flag');
  assert.strictEqual(puos.splitRes.puosNudge.active, false, 'Splitting Squat into 2x3 across days clears PUOS nudge');
});

test('v1.19 RPE-Adjusted computeMuscleRecovery() Weighting Preserves persMult & <50% Green Advisory', () => {
  const rec = vm.runInContext(`(() => {
    U.profile.sysSens = 1.0;
    const t24 = new Date(Date.now() - 24 * 36e5).toISOString();
    U.history = [{
      id: 'rec_hi', date: t24, dayName: 'Day 1', unit: 'kg', bw: 74,
      exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, muscle: 'Quads', equip: 'Machine', eimdTier: 'Mod', effortType: 'RPE', sets: [{ weight: 60, reps: 10, effort: 10.0 }, { weight: 60, reps: 10, effort: 9.5 }] }]
    }];
    const hiRec = computeMuscleRecovery().Quads;

    U.history = [{
      id: 'rec_lo', date: t24, dayName: 'Day 1', unit: 'kg', bw: 74,
      exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, muscle: 'Quads', equip: 'Machine', eimdTier: 'Mod', effortType: 'RPE', sets: [{ weight: 60, reps: 10, effort: 6.5 }, { weight: 60, reps: 10, effort: 6.5 }] }]
    }];
    const loRec = computeMuscleRecovery().Quads;
    return { hiRec, loRec };
  })()`, sandbox);
  assert(rec.hiRec.estWindow > rec.loRec.estWindow, `RPE 9.5-10 sets must extend recovery window (${rec.hiRec.estWindow}h) vs RPE 6.5 sets (${rec.loRec.estWindow}h)`);
  assert(rec.hiRec.pct < rec.loRec.pct, `RPE 9.5-10 sets should show lower % recovered at 24h (${rec.hiRec.pct}%) than RPE 6.5 (${rec.loRec.pct}%)`);
});

test('v1.19 Complex-to-Simple Transfer Asymmetry (MPDS/Hybrid) & Text-Only Common-Mistake Cues', () => {
  const tr = vm.runInContext(`(() => {
    U.profile.trainMode = 'hybrid';
    U.blockHistory = [
      { blockNum: 1, weeks: 4, lifts: { pullup: { qualifying: true, score: 1.0, gainPctPerWeek: 0.4 } }, accProfile: { Lats: { weeklySets: 4, dominantProfile: 'lengthened', topLifts: [{ id: 'ex_l1', name: 'Neutral Lat Pulldown', exposures: 4, weeklySets: 4, rp: 'lengthened' }] } } },
      { blockNum: 2, weeks: 4, lifts: { pullup: { qualifying: true, score: 2.5, gainPctPerWeek: 1.2 } }, accProfile: { Lats: { weeklySets: 4, dominantProfile: 'lengthened', topLifts: [{ id: 'ex_l1', name: 'Neutral Lat Pulldown', exposures: 4, weeklySets: 4, rp: 'lengthened' }] } } }
    ];
    const ins = getAccessoryTransferInsights('pullup', U);
    const cues = {
      row: getCommonMistakeCue('Barbell Row'),
      inc: getCommonMistakeCue('Incline Barbell Bench'),
      push: getCommonMistakeCue('Push-Up'),
      slp: getCommonMistakeCue('Single-Leg Press'),
      rpd: getCommonMistakeCue('Reverse Pec Deck'),
      lpd: getCommonMistakeCue('Lat Pulldown')
    };
    U.blockHistory = [];
    return { ins, cues };
  })()`, sandbox);
  assert(tr.ins && /force capacity/i.test(tr.ins.framingNote) && /force expression/i.test(tr.ins.framingNote), 'Coach must frame Force Capacity separately from Force Expression (80-95%)');
  assert(tr.ins && /pulldown/i.test(tr.ins.asymmetryNote) && /1:1/i.test(tr.ins.asymmetryNote), 'Pull-Up insights must include Pulldown-to-Pull-Up transfer asymmetry note');
  Object.entries(tr.cues).forEach(([k, txt]) => {
    assert(txt && txt.length > 15 && !/<img|<svg/i.test(txt), `Expected clean text-only mistake cue for ${k}, got ${txt}`);
  });
});

test('v1.19 Interactive Plate Builder (Barbell | Machine 2-Sided | Machine 1-Sided), barStep & Available Plates Re-Planner', () => {
  const pb = vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.barStep = 2.5;
    const bb100 = computePlatePlan(100, { mode: 'barbell', unit: 'kg', barWeight: 20, barStep: 2.5, standardRack: true });
    const bb15 = computePlatePlan(75, { mode: 'barbell', unit: 'kg', barWeight: 15, barStep: 2.5, standardRack: true });
    const m2 = computePlatePlan(120, { mode: 'machine2', unit: 'kg', standardRack: true });
    const m1 = computePlatePlan(35, { mode: 'machine1', unit: 'kg', standardRack: true });
    const no20 = computePlatePlan(100, { mode: 'barbell', unit: 'kg', barWeight: 20, barStep: 2.5, disabledPlates: [20, 25], standardRack: false });
    const no45lb = computePlatePlan(225, { mode: 'barbell', unit: 'lb', barWeight: 45, barStep: 5, disabledPlates: [45, 35], standardRack: false });
    const legacy = plateBreakdown(100, 'kg');
    return { bb100, bb15, m2, m1, no20, no45lb, legacy };
  })()`, sandbox);
  assert.strictEqual(pb.bb100.achievedW, 100);
  assert.strictEqual(pb.bb100.text, '2×20 /side');
  assert.strictEqual(pb.bb15.achievedW, 75);
  assert.strictEqual(pb.bb15.text, '20 + 10 /side');
  assert.strictEqual(pb.m2.barWeight, 0);
  assert.strictEqual(pb.m2.achievedW, 120);
  assert.strictEqual(pb.m2.text, '3×20 /side');
  assert.strictEqual(pb.m1.sides, 1);
  assert.strictEqual(pb.m1.achievedW, 35);
  assert.strictEqual(pb.m1.text, '20 + 15 on peg');
  assert.strictEqual(pb.no20.achievedW, 100);
  assert(!pb.no20.text.includes('20'), `Disabled 20kg plates must not appear in re-planned load, got ${pb.no20.text}`);
  assert.strictEqual(pb.no45lb.achievedW, 225);
  assert(!pb.no45lb.text.includes('45'), `Disabled 45lb plates must not appear in re-planned load, got ${pb.no45lb.text}`);
  assert.strictEqual(pb.legacy, '2×20 /side', '2-arg plateBreakdown backward compatibility preserved');
});

test('v1.19 Split Exercise Notes (Setup Sticky vs Next Time One-Off), Migration & New Gym Reset', () => {
  const notesRes = vm.runInContext(`(() => {
    const migrated = migrateExNotes({ ex_q4: '  Seat 4 · Pad 2  ', sbd_sq: { setup: 'J-cup 11', next: 'Stay tight', nextSesId: 's_old' } });
    U.exNotes = { ex_q4: { setup: 'Seat 4', next: 'Add 2.5kg next time', nextSesId: 's_prev' }, sbd_sq: { setup: 'J-cup 11', next: 'Written today', nextSesId: 's_cur' } };
    U.activeSession = {
      id: 's_cur', dayId: 'd1', dayName: 'Day 1', block: 'Block 1', bw: 74, started: new Date().toISOString(),
      exercises: [
        { liftId: 'ex_q4', name: 'Leg Extension', isSbd: false, muscle: 'Quads', equip: 'Machine', etype: 'RIR', sets: [{ w: 60, r: 10, e: 1, dn: true }] },
        { liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', muscle: 'Quads', equip: 'Barbell', etype: 'RPE', sets: [{ w: 140, r: 3, e: 7.5, dn: true }] }
      ]
    };
    commitFinSes();
    const afterFinQ4 = getExNotes('ex_q4', U);
    const afterFinSq = getExNotes('sbd_sq', U);
    dismissExNextNote('sbd_sq');
    const afterDismissSq = getExNotes('sbd_sq', U);

    // New Gym Reset clears Machine/Cable setup but preserves Machine/Cable next and Barbell setup
    U.exNotes = { ex_q4: { setup: 'Old gym seat 4', next: 'Try single leg', nextSesId: null }, sbd_sq: { setup: 'J-cup 11', next: '', nextSesId: null } };
    applyNewGymReset({ machineEra: true, clearNotes: true });
    return { migrated, afterFinQ4, afterFinSq, afterDismissSq, gymResetQ4: getExNotes('ex_q4', U), gymResetSq: getExNotes('sbd_sq', U) };
  })()`, sandbox);
  assert.strictEqual(notesRes.migrated.ex_q4.setup, 'Seat 4 · Pad 2');
  assert.strictEqual(notesRes.migrated.ex_q4.next, '');
  assert.strictEqual(notesRes.afterFinQ4.setup, 'Seat 4', 'Sticky setup note must survive session completion');
  assert.strictEqual(notesRes.afterFinQ4.next, '', 'Prior Next Time note must auto-clear once session is logged');
  assert.strictEqual(notesRes.afterFinSq.next, 'Written today', 'Newly written Next Time note from current session must survive commitFinSes for next workout');
  assert.strictEqual(notesRes.afterDismissSq.next, '', '1-tap dismissExNextNote clears Next Time note');
  assert.strictEqual(notesRes.afterDismissSq.setup, 'J-cup 11', '1-tap dismissExNextNote preserves sticky setup note');
  assert.strictEqual(notesRes.gymResetQ4.setup, '', 'New Gym Reset must clear Machine/Cable setup note');
  assert.strictEqual(notesRes.gymResetQ4.next, 'Try single leg', 'New Gym Reset must preserve Machine/Cable Next Time reminder');
  assert.strictEqual(notesRes.gymResetSq.setup, 'J-cup 11', 'New Gym Reset must preserve Barbell setup note');
});

test('v1.19 Swap & + Add Exercise Recall (Built-in/Custom, Logged-First, guestGym & gymResetAt)', () => {
  const rec = vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.gymResetAt = now - 3 * 864e5;
    U.customEx = [{ id: 'cx_demo', name: 'Z-Custom Fly', muscle: 'Chest', muscles: { Chest: 1 }, region: 'Chest', equip: 'Cable', cenMult: 0.75, eimdTier: 'Mod', custom: true }];
    U.history = [
      { id: 'h_guest', date: new Date(now - 1 * 864e5).toISOString(), guestGym: true, unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', sets: [{ weight: 99, reps: 10, effort: 1, e1rm: 135 }] }] },
      { id: 'h_old_mach', date: new Date(now - 6 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', sets: [{ weight: 70, reps: 10, effort: 1, e1rm: 95 }] }] },
      { id: 'h_old_bb', date: new Date(now - 6 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, sets: [{ weight: 100, reps: 5, effort: 8, e1rm: 120 }] }] },
      { id: 'h_cust', date: new Date(now - 1 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'cx_demo', name: 'Z-Custom Fly', sets: [{ weight: 25, reps: 12, effort: 1, e1rm: 36 }] }] }
    ];
    const rMach = getExerciseRecall('ex_q4', U);
    const rBar = getExerciseRecall('sbd_bp', U);
    const rCust = getExerciseRecall('cx_demo', U);
    state.liveAddQ = ''; state.liveAddMuscle = 'Chest';
    const addHtml = renderLiveAddExList();
    U.profile.gymResetAt = null;
    U.customEx = [];
    return { rMach, rBar, rCust, addHtml };
  })()`, sandbox);
  assert.strictEqual(rec.rMach, null, 'Machine recall must ignore both guestGym and pre-gymResetAt sessions');
  assert(rec.rBar && rec.rBar.text.includes('Done before · 100kg × 5'), `Barbell recall must survive gymResetAt, got ${JSON.stringify(rec.rBar)}`);
  assert(rec.rCust && rec.rCust.text.includes('Done before · 25kg × 12'));
  assert(rec.addHtml.includes('Custom') && rec.addHtml.includes('Built-in') && rec.addHtml.includes('Done before · 25kg × 12'));
  assert(rec.addHtml.indexOf('Z-Custom Fly') < rec.addHtml.indexOf('Pec Deck'), 'Previously logged exercises must sort ahead of unlogged matches');
});

test('v1.19 Quick-Log ✓✓, Inline ↑ Beat / PR Badges & Post-Session vs Last Time Diff', () => {
  const ql = vm.runInContext(`(() => {
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.gymResetAt = null;
    U.history = [{
      id: 'h_prev_ql', date: new Date(now - 3 * 864e5).toISOString(), dayName: 'Day 1', unit: 'kg', bw: 74,
      exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', sets: [{ weight: 147.5, reps: 10, effort: 8.0, e1rm: 210 }] }]
    }];
    U.activeSession = {
      id: 's_ql', dayId: 'd1', dayName: 'Day 1', block: 'Block 1', bw: 74, started: new Date().toISOString(),
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', etype: 'RPE',
        sets: [
          { w: 150, r: 11, e: 8.0, planW: 150, planR: 10, planE: 8.0, dn: false },
          { w: 100, r: 5, e: 4.5, planW: 100, planR: 5, planE: 5.0, dn: false }
        ]
      }]
    };
    const lowRpeCheck = evalSetBeatAndPR(U.activeSession.exercises[0], U.activeSession.exercises[0].sets[1], U.activeSession, U);
    const guestCheck = evalSetBeatAndPR(U.activeSession.exercises[0], U.activeSession.exercises[0].sets[0], { ...U.activeSession, guestGym: true }, U);
    logAllRemainingSets(0);
    logAllRemainingSets(0); // idempotent double tap
    const set0 = U.activeSession.exercises[0].sets[0];
    const set1 = U.activeSession.exercises[0].sets[1];
    commitFinSes();
    const sum = summarizeSession(U.history[0]);
    return { lowRpeCheck, guestCheck, set0, set1, vsLastTime: sum.vsLastTime };
  })()`, sandbox);
  assert.strictEqual(ql.lowRpeCheck.pr, false);
  assert.strictEqual(ql.lowRpeCheck.beat, false, '< RPE 5 set must not fire PR or Beat badges');
  assert.strictEqual(ql.guestCheck.pr, false);
  assert.strictEqual(ql.guestCheck.beat, false, 'guestGym set must not fire PR or Beat badges');
  assert.strictEqual(ql.set0.dn, true);
  assert.strictEqual(ql.set1.dn, true);
  assert.strictEqual(ql.set0.beat, true, '150x11 beating 147.5x10 must trigger ↑ Beat badge');
  assert.strictEqual(ql.set0.pr, true, '150x11 exceeding prior e1RM must trigger PR badge');
  assert(ql.vsLastTime.length === 1 && ql.vsLastTime[0].text.includes('150kg × 11') && ql.vsLastTime[0].text.includes('147.5kg × 10'), `Expected vsLastTime diff, got ${JSON.stringify(ql.vsLastTime)}`);
});

test('v1.19 Rest Timer Next-Set Preview (Bilateral & L/R) + Persisted Start Automatically Toggle', () => {
  const tmRes = vm.runInContext(`(() => {
    U.profile.unit = 'kg';
    U.profile.restMode = 'auto';
    U.profile.autoStartRest = true;
    U.activeSession = {
      id: 's_tm', dayId: 'd1', dayName: 'Day 1', started: new Date().toISOString(),
      exercises: [
        { liftId: 'sbd_bp', name: 'Comp Bench', isSbd: true, etype: 'RPE', sets: [{ w: 100, r: 3, e: 8.0, dn: true }, { w: 90, r: 5, e: 7.0, dn: false }] },
        { liftId: 'ex_b1', name: 'Recline DB Curl', isSbd: false, unilateral: true, etype: 'RIR', sets: [{ w: 14, r: 10, e: 1, dn: false, side: 'L' }, { w: 14, r: 10, e: 1, dn: false, side: 'R' }] }
      ]
    };
    state.lastLoggedEi = 0;
    const prevBil = getNextUnloggedSetPreview(U.activeSession);
    state.lastLoggedEi = 1;
    const prevUni = getNextUnloggedSetPreview(U.activeSession);

    queueRestTimerForSet(120, 'Test auto');
    const runWhenOn = tm.run;
    togAutoStartRest();
    const prefAfterToggle = U.profile.autoStartRest;
    queueRestTimerForSet(150, 'Test manual start');
    const runWhenOff = tm.run;
    const queuedRem = tm.rem;
    togAutoStartRest();
    U.activeSession = null;
    clrTm();
    return { prevBil, prevUni, runWhenOn, prefAfterToggle, runWhenOff, queuedRem };
  })()`, sandbox);
  assert.strictEqual(tmRes.prevBil.text, 'Next: Set 2 · 90kg × 5');
  assert.strictEqual(tmRes.prevUni.text, 'Next: Set 1 (L) · 14kg × 10');
  assert.strictEqual(tmRes.runWhenOn, true, 'Auto-start ON must launch rest timer immediately');
  assert.strictEqual(tmRes.prefAfterToggle, false, 'togAutoStartRest must toggle persisted U.profile.autoStartRest');
  assert.strictEqual(tmRes.runWhenOff, false, 'Auto-start OFF must queue duration without running countdown');
  assert.strictEqual(tmRes.queuedRem, 150);
});

test('v1.19 Progression Analytics (±2.5% Meaningful-Change Threshold, Missed ≠ Stalled & Pure Helpers)', () => {
  const pa = vm.runInContext(`(() => {
    const cFlatPos = classifyMeaningfulChange(2.4);
    const cFlatNeg = classifyMeaningfulChange(-2.5);
    const cUp = classifyMeaningfulChange(2.6);
    const cDown = classifyMeaningfulChange(-3.0);

    // Missed ≠ Stalled: 5 sessions spanning 35 days where 3 are missed/shielded/guestGym must NOT mark stalled
    const now = Date.now();
    U.profile.unit = 'kg';
    U.profile.gymResetAt = now - 12 * 864e5;
    U.profile.cycleResetAt = now - 10 * 864e5;
    U.days = [{ id: 'd1', name: 'Day 1', sbdSlots: [{ liftId: 'sbd_sq', topSingle: true, topReps: 1, topRpe: 8.0, sets: 2, reps: '3', mode: 'RPE', val: 7.0 }], items: [{ liftId: 'ex_q4', sets: 2, repRange: '8-12', effortType: 'RIR', effort: 1 }] }];
    U.history = [
      { id: 'ms1', date: new Date(now - 35 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', effortType: 'RIR', sets: [{ weight: 60, reps: 10, effort: 1, e1rm: 82 }] }] },
      { id: 'ms2', date: new Date(now - 28 * 864e5).toISOString(), guestGym: true, unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', effortType: 'RIR', sets: [{ weight: 55, reps: 10, effort: 1, e1rm: 75 }] }] },
      { id: 'ms3', date: new Date(now - 21 * 864e5).toISOString(), badContext: true, unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', effortType: 'RIR', sets: [{ weight: 55, reps: 10, effort: 1, e1rm: 75 }] }] },
      { id: 'ms4', date: new Date(now - 14 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', effortType: 'RIR', sets: [{ weight: 60, reps: 10, effort: 1, e1rm: 82, ctxTag: 'miss' }] }] },
      { id: 'ms5', date: new Date(now - 2 * 864e5).toISOString(), unit: 'kg', exercises: [{ liftId: 'ex_q4', name: 'Leg Extension', effortType: 'RIR', sets: [{ weight: 60, reps: 10, effort: 1, e1rm: 82 }] }] }
    ];
    const stallAcc = computeLiftStallState('ex_q4', U);

    // Pure normalized series & milestone markers on Squat across 4w/8w/12w/all
    U.history = [
      { id: 'sq1', date: new Date(now - 50 * 864e5).toISOString(), unit: 'kg', bw: 74, exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', coachRule: 'build', sets: [{ weight: 150, reps: 3, effort: 8.0, e1rm: 180, equipTags: [] }] }] },
      { id: 'sq2', date: new Date(now - 18 * 864e5).toISOString(), unit: 'kg', bw: 74, badContext: true, exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', offOrder: true, sets: [{ weight: 145, reps: 3, effort: 8.0, e1rm: 174, equipTags: ['beltless'] }] }] },
      { id: 'sq3', date: new Date(now - 3 * 864e5).toISOString(), unit: 'kg', bw: 74, exercises: [{ liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', effortType: 'RPE', coachRule: 'lift_pivot', sets: [{ weight: 160, reps: 3, effort: 8.0, e1rm: 192, equipTags: [] }] }] }
    ];
    const ser4 = buildNormalizedProgressSeries('sbd_sq', '4w', 'e1rm', U);
    const ser8 = buildNormalizedProgressSeries('sbd_sq', '8w', 'e1rm', U);
    const band = getPrescribedTargetBand('sbd_sq', U);
    U.profile.gymResetAt = null;
    U.profile.cycleResetAt = null;
    return { cFlatPos, cFlatNeg, cUp, cDown, stallAcc, ser4, ser8, band };
  })()`, sandbox);
  assert.strictEqual(pa.cFlatPos.status, 'flat');
  assert.strictEqual(pa.cFlatNeg.status, 'flat');
  assert.strictEqual(pa.cFlatPos.label, 'No meaningful change');
  assert.strictEqual(pa.cUp.status, 'up');
  assert.strictEqual(pa.cDown.status, 'down');
  assert.strictEqual(pa.stallAcc.stalled, false, 'Missed/shielded/guestGym sessions must NEVER trigger stalled state');
  assert.strictEqual(pa.ser4.points.length, 2, '4w window should include only last 28d points');
  assert.strictEqual(pa.ser8.points.length, 3, '8w window should include all 3 points within 56d');
  assert(pa.ser8.deltaPct > 5 && pa.ser8.changeClass.status === 'up');
  assert(pa.ser8.points[2].sets.length === 1, 'Normalized series points must expose dot-drilldown session sets');
  const mTypes = Array.from(pa.ser8.milestones).map(m => m.type);
  assert(mTypes.includes('cycleResetAt') && mTypes.includes('coachRule') && mTypes.includes('gearChange') && mTypes.includes('shielded') && mTypes.includes('offOrder'), `Expected milestone markers, got ${JSON.stringify(mTypes)}`);
  assert(pa.band.hasTarget && pa.band.minLoad > 0 && pa.band.maxLoad >= pa.band.minLoad);
});

test('v1.19 Part 3 Hardening: Double-Tap Guards, localDateKey() TZ Safety, Input Hygiene & Account Delete/Recreate Isolation', () => {
  const h = vm.runInContext(`(() => {
    // 1) localDateKey() TZ & midnight safety
    const dkStr = localDateKey('2026-06-15');
    const dkMs = localDateKeyToMiddayMs('2026-06-15');
    const diff = localDayDiff('2026-12-30', '2027-01-02');
    const dkAlias = dateKey('2026-06-15');

    // 2) Input trimming & blank rejection
    const cleanLong = cleanText('   ' + 'A'.repeat(90) + '   ', INPUT_LIMITS.exName);
    const blankAcct = createLocalAccount('   ', '1234', { silent: true });

    // 3) Double-tap idempotency: startSes, addLiveExercise, commitFinSes
    U.days = [{ id: 'd_idemp', name: 'Day 1', sbdSlots: [], items: [{ liftId: 'ex_b1', sets: 1, repRange: '8-10', effortType: 'RIR', effort: 1 }] }];
    U.history = [];
    U.activeSession = null;
    startSes('d_idemp');
    const firstSesId = U.activeSession.id;
    startSes('d_idemp'); // rapid double-tap must not replace activeSession
    const secondSesId = U.activeSession.id;
    const beforeAddLen = U.activeSession.exercises.length;
    addLiveExercise('ex_q4');
    addLiveExercise('ex_q4'); // rapid double-tap within 350ms must add only once
    const afterAddLen = U.activeSession.exercises.length;
    U.activeSession.exercises[0].sets[0].dn = true;
    commitFinSes();
    commitFinSes(); // rapid double-tap must log only 1 history row
    const histCountAfterDoubleCommit = U.history.length;

    // 4) sanitizeImportedUser validation & migration (legacy exNotes, fatigued->fresh, bad schedule stripped)
    let badImpThrew = false;
    try { sanitizeImportedUser({ nope: true }, 'test_user', 'Test'); } catch { badImpThrew = true; }
    const impClean = sanitizeImportedUser({
      data: {
        profile: { displayName: '   ' + 'Lifter '.repeat(12), unit: 'kg', compName: '  Nationals  ' },
        exNotes: { ex_q4: '  Legacy Seat 3  ' },
        schedule: { '2026-06-15': 'd1', 'not-a-date': 'd2' },
        days: [{ id: 'd1', name: '   Push   ', sbdSlots: [{ liftId: 'sbd_bp', topPos: 'fatigued', sets: 2, reps: '3', mode: 'RPE', val: 7 }], items: [] }],
        history: [{ id: 'valid1', date: new Date().toISOString(), dayName: 'Push', exercises: [] }, { id: 'bad1', date: 'not-a-date', exercises: [] }]
      }
    }, 'test_user', 'Test');

    // 5) Account Delete -> Recreate Isolation (zero stale blockState / exConfig / exNotes / schedule)
    const prevActive = activeId;
    const prevU = U;
    const accId = createLocalAccount('IsoUser', '1234', { silent: true });
    U.blockState.blockNum = 7;
    U.exConfig.ex_q4 = { loadType: 'pin', pinStep: 15 };
    U.exNotes.ex_q4 = { setup: 'Old Gym Seat 9', next: 'Old note', nextSesId: null };
    U.schedule['2026-08-01'] = 'd1';
    save();
    const deleted = deleteAccount(accId);
    const wipedRaw = localStorage.getItem(K_PFX + accId);
    const recreatedId = createLocalAccount('IsoUser', '1234', { silent: true });
    const freshSnap = {
      blockNum: U.blockState.blockNum,
      exConfigKeys: Object.keys(U.exConfig || {}).length,
      exNotesKeys: Object.keys(U.exNotes || {}).length,
      scheduleKeys: Object.keys(U.schedule || {}).length,
      historyLen: (U.history || []).length
    };
    deleteAccount(recreatedId);
    activeId = prevActive;
    U = prevU;
    return { dkStr, dkMs, diff, dkAlias, cleanLong, blankAcct, firstSesId, secondSesId, beforeAddLen, afterAddLen, histCountAfterDoubleCommit, badImpThrew, impClean, deleted, wipedRaw, recreatedId, freshSnap };
  })()`, sandbox);

  assert.strictEqual(h.dkStr, '2026-06-15', 'localDateKey must preserve YYYY-MM-DD strings without UTC shift');
  assert.strictEqual(h.dkAlias, '2026-06-15');
  assert(Number.isFinite(h.dkMs));
  assert.strictEqual(h.diff, 3, 'localDayDiff must compute exact calendar day difference across year boundary');
  assert(!html.includes('toISOString().slice(0, 10)') && !html.includes('toISOString().slice(0,10)'), 'index.html must not mix UTC toISOString().slice(0,10) for local dates');
  assert.strictEqual(h.cleanLong.length, 60, 'cleanText must enforce INPUT_LIMITS caps');
  assert.strictEqual(h.blankAcct, null, 'Whitespace-only username must be rejected');
  assert.strictEqual(h.firstSesId, h.secondSesId, 'Rapid double-tap on startSes must not overwrite active session');
  assert.strictEqual(h.afterAddLen, h.beforeAddLen + 1, 'Rapid double-tap on addLiveExercise must add only once');
  assert.strictEqual(h.histCountAfterDoubleCommit, 1, 'Rapid double-tap on commitFinSes must create only 1 history row');
  assert.strictEqual(h.badImpThrew, true, 'Invalid import JSON must throw cleanly before touching live user state');
  assert.strictEqual(h.impClean.exNotes.ex_q4.setup, 'Legacy Seat 3', 'Import must migrate legacy plain-string exNotes');
  assert.strictEqual(h.impClean.days[0].sbdSlots[0].topPos, 'fresh', 'Import must normalize legacy fatigued topPos to fresh');
  assert.strictEqual(h.impClean.schedule['not-a-date'], undefined, 'Import must discard invalid schedule keys');
  assert.strictEqual(h.impClean.history.length, 1, 'Import must filter out corrupted history rows with invalid dates');
  assert.strictEqual(h.deleted, true);
  assert.strictEqual(h.wipedRaw, null, 'Deleting account must wipe kinetic_u_<id> from localStorage');
  assert.strictEqual(h.recreatedId, 'isouser');
  assert.strictEqual(h.freshSnap.blockNum, 1, 'Recreated account must inherit zero stale blockState');
  assert.strictEqual(h.freshSnap.exConfigKeys, 0, 'Recreated account must inherit zero stale exConfig');
  assert.strictEqual(h.freshSnap.exNotesKeys, 0, 'Recreated account must inherit zero stale exNotes');
  assert.strictEqual(h.freshSnap.scheduleKeys, 0, 'Recreated account must inherit zero stale schedule');
  assert.strictEqual(h.freshSnap.historyLen, 0);
});

test('v1.19 Spot-Check Guards: Batch ✓✓ Rest-Gap Safety, Manual restMode Auto-Start, All-Disabled Plates & Last-Account Delete View', () => {
  const sc = vm.runInContext(`(() => {
    // 1) Batch logAllRemainingSets (>1 sets) sets loggedAt=null so evalAutoreg/history never false-triggers rushed rest
    U.profile.unit = 'kg';
    U.activeSession = {
      id: 's_batch', dayId: 'd1', dayName: 'Day 1', started: new Date().toISOString(),
      exercises: [{
        liftId: 'sbd_sq', name: 'Comp Squat', isSbd: true, isComp: true, compKey: 'squat', cenMult: 1.35, etype: 'RPE',
        sets: [
          { w: 140, r: 3, e: 7.0, planW: 140, planR: 3, planE: 7.0, dn: true, loggedAt: Date.now() - 45000 },
          { w: 140, r: 3, e: 8.5, planW: 140, planR: 3, planE: 7.0, dn: false },
          { w: 140, r: 3, e: 8.5, planW: 140, planR: 3, planE: 7.0, dn: false }
        ]
      }]
    };
    logAllRemainingSets(0);
    const batchLoggedAt1 = U.activeSession.exercises[0].sets[1].loggedAt;
    const batchLoggedAt2 = U.activeSession.exercises[0].sets[2].loggedAt;
    const batchAutoSug = U.activeSession.exercises[0].autoSug;
    U.activeSession = null;

    // 2) Legacy restMode:'manual' profile migrates to autoStartRest:false & does not auto-start countdown
    const b = blankUser('leg_man', 'LegacyManual');
    const migMan = migrateProfile({ restMode: 'manual', manualRestSec: 180 }, b.profile);
    const migAuto = migrateProfile({ restMode: 'auto' }, b.profile);
    const impMan = sanitizeImportedUser({
      data: {
        profile: { displayName: 'ManualUser', restMode: 'manual', disabledPlates: { kg: [20], lb: [45] } },
        days: [{ id: 'd1', name: 'Day 1', sbdSlots: [], items: [] }]
      }
    }, 'leg_man', 'LegacyManual');
    const prevProf = U.profile;
    U.profile = { ...U.profile, restMode: 'manual', autoStartRest: undefined };
    clrTm(); tm.run = false;
    queueRestTimerForSet(180, 'Manual Rest (3:00)');
    const ranInManual = tm.run;
    U.profile = prevProf;
    clrTm();

    // 3) Disabling all KG plates never crashes and leaves LB unaffected
    const allOffKg = computePlatePlan(100, { mode: 'barbell', unit: 'kg', barWeight: 20, barStep: 2.5, disabledPlates: [25, 20, 15, 10, 5, 2.5, 1.25] });
    const lbUnaffected = computePlatePlan(225, { mode: 'barbell', unit: 'lb', barWeight: 45, barStep: 5, disabledPlates: [] });

    // 4) Deleting the last remaining account clears kinetic_active_v8 and lands on Create Account view (state.auth === 'signup')
    const prevAct = activeId, prevU = U, prevReg = localStorage.getItem(K_REG);
    localStorage.setItem(K_REG, JSON.stringify({}));
    const soloId = createLocalAccount('SoloUser', '1234', { silent: true });
    deleteAccount(soloId);
    const afterSolo = { activeId, uNull: U === null, actKey: localStorage.getItem(K_ACT), authTab: state.auth };
    if (prevReg != null) localStorage.setItem(K_REG, prevReg);
    activeId = prevAct; U = prevU;

    return { batchLoggedAt1, batchLoggedAt2, batchAutoSug, migMan, migAuto, impMan, ranInManual, allOffKg, lbUnaffected, afterSolo };
  })()`, sandbox);

  assert.strictEqual(sc.batchLoggedAt1, null, 'Batch-logged sets must not stamp fake inter-set timestamps');
  assert.strictEqual(sc.batchLoggedAt2, null);
  assert.strictEqual(sc.batchAutoSug, null, 'Batch-logging all remaining sets must not trigger rushed-rest banner');
  assert.strictEqual(sc.migMan.autoStartRest, false, 'Legacy restMode:manual users must default autoStartRest to false');
  assert.strictEqual(sc.migAuto.autoStartRest, true, 'Legacy restMode:auto users must default autoStartRest to true');
  assert.strictEqual(sc.impMan.profile.autoStartRest, false, 'sanitizeImportedUser must preserve manual non-auto-start default');
  assert.deepStrictEqual(Array.from(sc.impMan.profile.disabledPlates.kg), [20]);
  assert.deepStrictEqual(Array.from(sc.impMan.profile.disabledPlates.lb), [45]);
  assert.strictEqual(sc.ranInManual, false, 'queueRestTimerForSet must not auto-start in manual mode when autoStartRest is unset');
  assert.strictEqual(sc.allOffKg.text, 'Bar only');
  assert.strictEqual(sc.allOffKg.achievedW, 20);
  assert.strictEqual(sc.lbUnaffected.text, '2×45 /side');
  assert.strictEqual(sc.afterSolo.activeId, null);
  assert.strictEqual(sc.afterSolo.uNull, true);
  assert.strictEqual(sc.afterSolo.actKey, null);
  assert.strictEqual(sc.afterSolo.authTab, 'signup', 'Deleting the last remaining account must land cleanly on Create Account view');
});

console.log(`\nAll ${passed} KINETIC v1.19.0 math & coaching tests passed!`);
