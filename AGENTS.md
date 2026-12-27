# KINETIC Project Rules

## Core Architecture
- Keep KINETIC as a single-file, offline-first vanilla HTML/CSS/JS PWA (`index.html`), paired with `sw.js`, `manifest.json`, and `tests/math.test.js`.
- Do NOT convert this project to React, Vue, Vite, TypeScript, Tailwind, or multi-file build bundlers unless explicitly requested.
- Make surgical, minimal edits. Never rewrite unrelated sections.

## User Data & Storage Safety (Critical)
- NEVER rename, delete, or break `localStorage` keys: `kinetic_accounts_v8`, `kinetic_active_v8`, or `kinetic_u_`.
- Existing live users have real workout logs stored locally. Any new profile, exercise, or session field MUST include safe backward-compatible defaults in `blankUser()`, `loadUser()`, `migrateProfile()`, `migrateBlockState()`, `migrateRpeTables()`, and `onImport()`.

## Evidence-Based Coaching & Training Logic
- All training, readiness, fatigue, recovery, and progression logic must be evidence-based—no anecdotes or bro-science.
- Stay strictly volume-agnostic across low-volume (e.g., 1-set high-frequency), multi-set hypertrophy, and mixed-volume setups—match each user's chosen volume without biasing toward either, never drop a 1-set lift to 0 when trimming effort, and treat volume needs as context-dependent.
- Heavy top sets are always performed fresh (no fatigued singles).
- Keep ballistic Muscle-Up guardrails intact (<= 3 reps, <= 8.0 RPE, always fresh).
- Keep Full-Stack machine rep mode strictly capped at 10 reps max (or Gym Pin + Plate mode).
- Keep variation swaps opt-in and last-resort unless explicitly requested.

## UI & Mobile Safari Rules
- Preserve the clean, uncluttered Neo-Brutalist / Soft Pastel Light UI and fixed bottom 4-tab pill navigation.
- Every `<input>` and `<select>` element MUST stay `font-size: 16px` so iOS Safari never auto-zooms.
- Keep `touch-action: manipulation` and event-delegated live logging (`bindLiveDelegation()`).
- Do not re-add removed clutter (such as the old Auto-Arrange button).

## Versioning, Testing & Workflow
- When shipping a new version, update `APP_VERSION` in `index.html`, `CACHE_NAME` in `sw.js`, and the version assertion in `tests/math.test.js` together.
- Always run `node tests/math.test.js` after code changes and add new unit tests for every new feature or bug fix. Never ask to push if any test fails.
- Communicate with the user in plain, non-technical English: summarize what changed, confirm all tests passed, and wait for approval before pushing to GitHub.

## Pre-Push Audit Checklist
Before asking to commit, push, or merge any code update, verify and report pass/fail results for all 5 checks:
1. `node tests/math.test.js` passes 100% with new tests added for every change.
2. Zero undefined inline HTML handlers (`onclick`/`onchange`/`oninput`/`onsubmit`), zero duplicate top-level JS declarations, balanced CSS braces, and intact single `<style>`/`<script>` structure.
3. Every `<input>` and `<select>` stays `font-size: 16px` (preventing iOS Safari auto-zoom).
4. `localStorage` keys (`kinetic_accounts_v8`, `kinetic_active_v8`, `kinetic_u_`) and `loadUser()`/`onImport()` migrations are intact.
5. Edge-case review of the modified logic (e.g. legacy data compatibility, orphan superset cleanup, `setPlan` slicing, live session safety).
