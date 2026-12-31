# pi 1.12 migration analysis (draft for review — round 2)

Target: **minimum pi 1.12.0, no backward compatibility.** Current baseline: built
against pi 1.8.0 (devDep `^1.8.0`), with workarounds that reach back to pi-tui
1.4–1.6.

> **Review status:** advisor round 1 returned CHANGES REQUIRED; all six
> corrections are incorporated below (peerDependencies convention,
> promptGuidelines wording, modified-arrow behavior change, guard tests,
> dead code, fullscreen mouse guard). A second review pass covers the
> newly added §7 (freshly implement).

## 0. Empirical compatibility status (verified, not assumed)

| Check | Result |
| --- | --- |
| `tsc -p tsconfig.json` against `@earendil-works/pi-coding-agent@1.12.0` | **0 errors** |
| Unit tests (`npm test`, 173 tests) against 1.12.0 devDep | **173/173 pass** |
| Extension loaded by the real pi 1.12.0 binary (`--mode rpc -e index.ts`) | loads, `session_start` fires, no errors |
| Native overlap: does pi 1.12 ship its own background tasks? | **No.** `background_task`/`manage_background_task` remain extension-provided; native `bash` tool params are only `{ command, timeout? }`; `BashToolOutput` has no background concept |

API surface diff 1.8 → 1.12 (`dist/core/extensions/types.d.ts`): additive only —
`PendingNamespace` + `pi.registerPendingNamespace()`/`pi.getPendingNamespaces()`,
`ToolDefinition.directCallError`, `ToolDefinition.outputSchema` +
`AgentToolResult.structuredContent`, `Provider.getDefaultModelId?()`,
`SystemPromptModel`. `custom-editor.d.ts` is byte-identical. Docs diffs
(`extensions.md`, `tui.md`, `rpc*.md`, `message-types.md`, `session-format.md`,
`keybindings.md`, `themes.md`): additive only.

So this migration is **not** about fixing broken API calls — it is about
(a) deleting obsolete version workarounds, (b) adopting the features 1.8→1.12
added, (c) repointing the package metadata, and (d) confirming the handful of
behavioral contracts that a typecheck cannot prove.

## 1. REMOVE — obsolete version workarounds

### 1.1 `installMouseInputSplitter()` — `src/ui/dock.ts` (~line 446)

Monkey-patches `tui.handleTerminalInput` to split SGR mouse chunks that
terminals coalesce on fast drags. Written for "pi-tui 1.4–1.6's viewport parser
only accepts a chunk that is exactly one SGR sequence (still anchored in
1.6.0)".

pi-tui 1.12 fixed this at the source: `Terminal.setupStdinBuffer()` wraps stdin
in `StdinBuffer`, and `extractCompleteSequences()` splits a chunk into
individual complete sequences, emitting one per `data` event
(`stdin-buffer.js`: "Split accumulated buffer into complete sequences";
`terminal.js:150`: "Set up StdinBuffer to split batched input into individual
sequences"). The monkey-patch is dead weight and a fragile `as unknown as`
encapsulation break. **Remove entirely** (function + `splitterTui`/
`restoreSplitter` state in `installDock` + call in `dispose`).

### 1.2 `splitCoalescedMouseInput()` — `src/ui/terminal-mouse.ts`

Only consumer was the splitter above. **Remove**, plus its test block in
`tests/dock-merged-scroll.test.ts:546`.

### 1.3 Hand-rolled Kitty/CSI-u key fallbacks — `src/ui/dock.ts`

`kittyArrow()` (`\x1b[O[A-D]` / `\x1b[[0-9;:]*[A-D]`), the CSI-u regexes for
escape (`/^\u001b\[1?27(;[0-9:]+)?u$/`), enter (`/^\u001b\[1?3(;[0-9:]+)?u$/`),
pageUp/pageDown (`\x1b[5~`/`\x1b[6~` with params), home/end variants.
pi-tui 1.12 `keys.js` natively parses Kitty CSI-u (incl. event types and
alternate keys, `keys.js:449-462`), modified arrows `\x1b[1;<mod>[:<ev>]A-D`
(`:467`), functional keys `\x1b[<n>;<mod>[:<ev>]~` incl. 5/6 (`:474-499`),
`\x1b[1;<mod>H/F` (`:516`), and `matchesKey(escape)` covers `\x1b`, kitty and
modifyOtherKeys forms (`:726-731`). **Simplify to `matchesKey(data, Key.x)`
only**; delete the regexes, `DOWN_SEQUENCES`/`UP_SEQUENCES`/`LEFT_SEQUENCES`
and `kittyArrow`. Keep the free literal checks (`data === "\x1b"`,
`data === "\r"`, `data === "\t"`) — redundant but harmless.

⚠ **This is a deliberate behavior change, not a pure no-op** (round-1
correction): `kittyArrow()` matched modified arrows (e.g. ctrl+up
`\x1b[1;5A`) with any modifier, while `matchesKey(data, Key.up)` correctly
returns false for modified arrows — the dock will no longer swallow
ctrl/alt/shift-modified arrows (desirable: the editor keeps them). Note it in
the CHANGELOG.

Regression protection for the rewrite must come from ported tests — see §7 F4.

## 2. KEEP — verified still correct on 1.12 (do not touch)

| Piece | Why it survives |
| --- | --- |
| `enableTerminalMouse`/`disableTerminalMouse` raw sequences | Still required: pi 1.12 regular mode uses `TuiMainScreen`, which has **zero** mouse parsing/dispatch. Extension is the only mouse enabler there. |
| Raw `parseMouseInput` wheel/click routing in regular mode | Same reason — no native dispatch exists in main-screen mode. |
| Widget `handleMouse` + `isViewportTUI(tui)` gating | Still correct: only `TuiAltScreen` (fullscreen) implements `VIEWPORT_TUI` and dispatches normalized `TuiMouseEvent` to components; `mouse?: boolean` defaults to **true** there, so the dock's drag-grip/click paths work in fullscreen exactly as before. |
| `ctx.ui.setWidget(key, factory, { placement: "belowEditor" })` | `ExtensionUIContext.setWidget`/`WidgetPlacement` unchanged. |
| `pi.on("tool_call")` in-place `event.input` mutation | Documented contract unchanged in 1.12 ("To modify arguments, mutate `event.input` in place instead"). |
| `pi.sendMessage(..., { deliverAs: "followUp", triggerTurn })` | Signature/options unchanged. |
| `pi.appendEntry`, `pi.registerMessageRenderer`, `pi.registerCommand`, `pi.registerTool` | Unchanged; `ToolDefinition` fields used (`label`, `promptSnippet`, `prepareArguments`, `renderCall`, `renderResult`, `execute`) all present with same semantics. |
| `CustomEditor` subclass (`src/dock-editor.ts`) | `custom-editor.d.ts` byte-identical 1.8→1.12. |
| Subagent heuristics (`parentSession` header, `#hash` session name, `!hasUI`) | `SessionHeader.parentSession` still exists in 1.12; pi core still has no native subagent-session registry, and these detect the ecosystem's (pi-subagents) sessions. Keep. |
| `Symbol.for("pi-subagents:fleet-coordinator")` integration | Cross-extension contract (pi-subagents), not a pi API. Keep as soft/optional integration. |
| Session rebuild via `ctx.sessionManager.getBranch()` | `getBranch` unchanged (still in `ReadonlySessionManager`); custom-entry/message shapes unchanged. |
| Registry/nice/probe/config/log-reader/debug | Pure node, pi-independent. |
| Fixed-height padded dock geometry (PRD-007) | Actually a *better* fit for 1.12's row-identity line-diff renderer (unchanged rows reuse last frame's result). |

## 3. ADOPT — capabilities not yet taken (available pre-1.12; docs expanded in 1.12)

### 3.1 `outputSchema` + `structuredContent` on the tools

`ToolDefinition.outputSchema` + returning `structuredContent` in
`AgentToolResult`: codemode scripts then receive machine-readable results
instead of parsing text. (Present since pi 1.8 — adopted late, not a 1.12
gate. Full design in §7 F1.)

- `background_task` → declare output schema `{ taskId, logPath, status, ... }`
  and return the `BgTask` snapshot (minus heavy fields) as
  `structuredContent`.
- `manage_background_task` → declare per-action output (list: array of task
  summaries; status/logs: task + log text meta; kill/input: ack) and return
  `structuredContent`.

### 3.2 `promptGuidelines` bullets

Both tools only set `promptSnippet` + long `description`. Adding 1–2
`promptGuidelines` puts the anti-polling rule into the default system prompt
`<rules>` section, where the model actually reads rules.

⚠ **Wording constraint (docs/extensions.md, "Important"):** bullets are
appended flat to `<rules>` with **no tool-name prefix** — each bullet must
name its tool explicitly ("Use background_task for ...", never "Use this tool
when ...").

### 3.3 Package metadata

- `package.json`: devDependency `@earendil-works/pi-coding-agent` →
  `^1.12.0` (pin floor, no back-compat); bump extension `version` (0.1.0) +
  CHANGELOG entry documenting the floor.
- **Keep `peerDependencies` at `"*"`** (round-1 correction):
  `docs/packages.md` requires host-provided packages to be declared in
  `peerDependencies` with `"*"`; pi's resource loader never enforces peer
  ranges (only warns on `dependencies`), so `^1.12.0` there buys nothing and
  violates the convention. The floor lives in devDependencies, README and
  CHANGELOG only.
- **No min-pi-version manifest field exists** (verified):
  `readPiManifest` honors only `extensions/skills/prompts/themes/changelogPath`.
  The README "Requires pi ≥ 1.12" line is the gate.

### 3.4 Deliberately NOT adopted

- `pi.registerPendingNamespace()` — tools are registered synchronously inside
  `session_start`, before the first prompt; no late/async registration exists.
- `directCallError` — both tools are direct-call (`exposure` default); nothing
  to explain.
- `reachesTools` / `prepareLoadout` — tools reach no other tools.

## 4. Behavioral deltas observed in pi 1.12 (awareness, likely no action)

1. **Wheel acceleration**: `TuiAltScreen` `wheelScrollLines: "auto"` can emit
   `wheelDelta` magnitudes > 1; the dock clamps to `Math.sign(wheelDelta)`
   (×3 rows). Optional polish: scale with magnitude.
2. **Mouse lifecycle in fullscreen**: `TuiAltScreen` enables/disables mouse
   reporting itself on enter/exit/suspend (re-enabling only on its next
   `enter`, `tui-alt-screen.js:202`). The extension's `enableTerminalMouse`
   at install and `disableTerminalMouse` at dispose are redundant there, and
   the dispose-disable desyncs TuiAltScreen's state until its next re-enable.
   **Adopt the guard (fresh §7 F3):** skip both extension-side enable and
   disable when `isViewportTUI(tui)`.
3. **RPC mode has `hasUI: true`** (observed in the smoke test) — the
   `!ctx.hasUI` subagent heuristic stays main-session in RPC, which is the
   desired behavior. No change.
4. **1.12 native bash timeout message fix** — no interaction: the extension
   re-nices commands but keeps the native tool executing.
5. **Theme tokens unchanged**: `theme-tokens.d.ts` is byte-identical 1.8→1.12;
   every token the UI uses (`dim`, `muted`, `accent`, `toolTitle`, `success`,
   `error`, `warning`, `toolOutput`, `mdLink`) resolves identically. No
   styling risk.

## 5. Execution plan (post-approval)

Two commits, per round-1 review:

**Commit (a) — deletions, guard, metadata, tests:**
1. §1 deletions (splitter, coalesced splitter fn, key-fallback regexes);
   update stale comments ("pi-tui 1.4–1.6 workaround" mentions) in
   `terminal-mouse.ts`/`dock.ts`.
2. §7 F3 fullscreen mouse guard (enable + disable).
3. §7 F5 dead-code deletion: `src/dock-editor.ts`, `src/ui/panel.ts` and their
   three test files, with §7 F4 ported tests preserving the coverage.
4. §7 F4 fresh regression tests (coalesced parity, navigation keys via
   `handleDockInput`, key-release no-op).
5. §3.3 metadata: devDep `^1.12.0`, peerDep stays `"*"`, version 0.1.0,
   CHANGELOG (floor + modified-arrow behavior change), README min-pi line,
   refresh PRD "verified against" headers.

**Commit (b) — fresh 1.12 feature work (executed):**
6. §7 F1 `outputSchema` + `structuredContent` on both tools (shared
   TaskSummary with pid, no origin/pgid; permissive all-optional manage
   schema with ok?/error?; registry throws caught at the tool layer so error
   results keep structured content).
7. §7 F2 tool-named `promptGuidelines` bullets.
8. §7 F7 `/bg-tasks` alias — dropped per maintainer decision (supersedes the
   round-2 "include" ruling); stale index.ts comment fixed. F6 deferred;
   F8 deferred pending PRD-001 amendment; F9 descoped in PRD-004.

Then: `npm run check` against the 1.12.0 install (devDep bumped — not the
stale local 1.8.0 tree), RPC smoke, (if a model key is available)
`e2e/regular.e2e.ts` TUI run.

## 6. Open questions for review

- Q1: Any objection to deleting the coalesced-mouse splitter based on
  StdinBuffer's behavior? (Evidence: `stdin-buffer.js` splits complete
  sequences per `data` event; `terminal.js` comment says exactly that.)
- Q2: Keep or drop the raw-mouse *click* handling (task-row selection) in
  regular mode? TuiMainScreen has no native mouse — without the extension's
  own parsing, mouse clicks/wheel do nothing in regular mode. Current plan:
  keep.
- Q3: `structuredContent` schemas — worth the added surface now, or defer to a
  separate PR? (Docs: tools declaring `outputSchema` "should always set
  structuredContent"; codemode scripts then get it instead of text.)
- Q4: Is there an official min-pi-version field in pi package manifests, or is
  peerDependencies the only signal?
- Q5: Anything in the 1.9–1.12 changelogs you consider load-bearing for this
  extension that I missed (e.g. 1.10's `registerPendingNamespace` breaking
  change to `reachesTools` — extension doesn't use `reachesTools`)?

---

## 7. FRESHLY IMPLEMENT — new code the 1.12-only release needs

Round-1 review resolved the pure-deletion half; this section is the other
half: code that must be **written fresh** (new implementations, replacements
for deleted approaches, and regression coverage the old code accidentally
provided).

### F1. `outputSchema` + `structuredContent` on both tools (required, commit b)

Available since pi 1.8 (`ToolDefinition.outputSchema`,
`AgentToolResult.structuredContent` — already shipped in the 1.8.0 tree;
docs expanded in 1.12), never adopted by this extension. Codemode scripts
receive `structuredContent` instead of parsing text; codemode's rule is "use
`structuredContent` if `outputSchema` is declared and `structuredContent !==
undefined`, **also for error results that carry one**"
(`dist/extensions/codemode/execute.js:441-448`) — so an error payload must be
*present*, not merely schema-valid. Fresh work:

- **One shared `TaskSummary` type** for both tools (a second spawn-time type
  buys nothing: spawn `status` is `"running"` with nulls): id, name?, command,
  status, **pid** (model can correlate with `ps`/kill; already exposed via
  `details`), exitCode, signal, startedAt, endedAt, logPath, cwd?,
  callerType?, subagentName?, bytesWritten?, reason?. **Drop `pgid`**
  (internal process-group detail) and `origin` (constant `"bg_task"`, zero
  information).
- **`background_task`**: declare `outputSchema` = TaskSummary; `execute`
  returns `structuredContent` alongside the existing text.
- **`manage_background_task`**: **one permissive `Type.Object` with
  all-optional fields** (no discriminated union — `isError` paths and
  per-action shapes must not fail schema validation), reusing the shared
  TaskSummary: `tasks?: TaskSummary[]` (list), `task?: TaskSummary`,
  `logs?: string`, `killed?: boolean`, `inputSent?: boolean`, plus
  **`ok?: boolean` and `error?: string`** so error outcomes carry a payload.
- Error paths to cover (round-2 correction — currently `{text, isError}`
  only): `bash-override.ts:320-330` (timeout rejection, missing command),
  `:459-462` (missing action), and `runTaskAction` returns at
  `bash-override.ts:99, :109, :111, :138` (missing action/taskId, unknown
  task, missing input).
- Update `runTaskAction` to return structured data alongside `text`.

### F2. Tool-named `promptGuidelines` bullets (required, commit b)

Per docs/extensions.md (flat `<rules>` append, no tool prefix), fresh bullets
for both tools, e.g.:
- `"For long-running commands (dev servers, watchers, builds), use
  background_task instead of bash; a completion notification arrives
  automatically — never poll."`
- `"Inspect or stop background work with manage_background_task
  (list/status/logs/kill/input); do not read log files directly."`

### F3. Mouse lifecycle fix (required, commit a) — corrected in round 2

Round-1 framing ("guard enable + disable") was wrong in an important way — the
install-time `enableTerminalMouse` (`dock.ts:824`) is **dead in all modes**:

- `capturedTui` is assigned only inside the render `factory` (`dock.ts:569`);
  the host calls the factory at render time, after `installDock` returns.
- `index.ts:387` calls `installDock(ctx, registry, controller, {})` —
  `options.getTui` is `undefined`.
- So at line 824 both are `undefined` and `enableTerminalMouse(undefined)`
  returns `false` without writing (`terminal-mouse.ts:122-130`).
- The only other enable sites were `ui/panel.ts:181` and `dock-editor.ts:30`
  — both tests-only, deleted by F5.

Consequence (verified against e2e): **regular-mode mouse has never been
enabled in production.** `e2e/regular.e2e.ts`'s raw-wheel assertions pass only
because the TuiTest harness injects SGR wheel bytes into the pty
unconditionally (its own header admits "pi parses no mouse sequences" in
regular mode); a real terminal sends no wheel bytes unless the app enables
reporting. This is nearly invisible because pi 1.12's default `tuiMode` is
`"fullscreen"` (docs/settings.md:100), where `TuiAltScreen` enables mouse
itself and dispatches normalized events to the widget.

Fresh implementation, corrected shape:
1. **Delete** the install-time `enableTerminalMouse` call (`dock.ts:824`) —
   dead code; do not "guard" it (`isViewportTUI(undefined)` would throw).
2. **Guard** the dispose-side disable (`dock.ts:817`):
   `const tui = capturedTui ?? options.getTui?.(); if (tui &&
   !isViewportTUI(tui)) disableTerminalMouse(tui);` — fullscreen
   `TuiAltScreen` owns the mouse sequences and its disable-on-exit pairing
   would otherwise be desynced.
3. Delete the now-unused `enableTerminalMouse` (helper + import); keep
   `disableTerminalMouse` + `parseMouseInput` in `terminal-mouse.ts`.
4. CHANGELOG/PRD-005 note: regular-mode mouse reporting was never enabled in
   production; relocating the enable into the render factory behind
   `!isViewportTUI(tui)` is a **product decision** (activates §6 Q2),
   explicitly out of scope for the migration release.

Unit assertions: dispose with a fake viewport TUI does not write DISABLE;
dispose with a plain fake TUI does.

### F4. Fresh regression tests for deleted fallbacks (required, commit a)

The old code accidentally provided coverage that must be re-implemented at the
surviving surface (`handleDockInput`), because its host (`DockEditor`) is
deleted (F5):

1. **Coalesced-chunk parity**: `parseMouseInput` on a multi-SGR chunk
   (`"\x1b[<32;1;2M\x1b[<32;1;3M\x1b[<0;1;4m"`) reports the summed wheel delta
   / last release exactly as the split inputs do (advisor round-1 #3 —
   `parseMouseInput` already loops via `matchAll`; this pins the contract).
2. **Navigation keys via `handleDockInput`** (ported from
   `tests/dock-editor.test.ts`, which dies with DockEditor): kitty CSI-u
   arrows (`\x1b[1;1:1A` / `\x1b[1;1:1B`), plain ESC byte, kitty escape
   (`\x1b[27;1:1u`-family), enter (`\r`), legacy/SS3 arrows — move selection,
   open detail, exit dock.
3. **Key-release no-op**: kitty release sequences (e.g. `\x1b[27;1:3u`) return
   `undefined` (the `isKeyRelease` guard survives).
4. **Auto-release**: typed keys pass through (`undefined`) when dock rows
   vanished / dock inactive (currently covered only via DockEditor).
5. **Modified-arrow pass-through**: `\x1b[1;5A` (ctrl+up) is NOT consumed by
   the dock after §1.3 (pins the deliberate behavior change).

### F5. Dead-code deletion with coverage port (required, commit a)

`src/dock-editor.ts` (`DockEditor`) and `src/ui/panel.ts` (`TasksPanel`/
`openTasksPanel`) are referenced **only from tests** — never from `index.ts`
or `e2e/` (verified by grep). They are leftovers of the pre-widget design
(PRD-004 v1). For a no-back-compat release: **delete** them plus
`tests/dock-editor.test.ts`, `tests/dock-tui.test.ts`,
`tests/panel-enhanced.test.ts`, preserving behavior coverage via §7 F4.
Rationale: the live input path is `ctx.ui.onTerminalInput` (regular) + widget
`handleMouse` (fullscreen); re-wiring DockEditor through
`ctx.ui.setEditorComponent` would replace pi's editor globally for no gain.

### F6. `/tasks` argument completions — DEFERRED (round-2 ruling)

`RegisteredCommand.getArgumentCompletions` exists since 1.8 but is unused.
Complete task ids ("task-1", prefixes) with status labels from the registry
for `/tasks <prefix>`. No 1.12 forcing function; human-only surface; `/tasks`
with no arg already shows all. Follow-up, not this release.

### F7. `/bg-tasks` alias — DROPPED (user decision, supersedes round-2 ruling)

The original review ruling was "include the alias"; the maintainer decided
against it: `/tasks` remains the sole command entry point, matching PRD-005's
own G8/N3 non-goals ("Remove `/bg-tasks` command alias"). Executed as: fix the
stale `index.ts` header comment that promised the alias, no new registration,
CHANGELOG note. `tests/e2e-rpc.mjs` already asserts `/bg-tasks` is absent.

### F8. Nice-wrap user-issued `!command` runs — DEFERRED, formally (round-2 ruling)

The `user_bash` event hook (exists in 1.8 and 1.12) would extend PRD-001 from
model-issued to user-issued commands (behind `PI_BASH_NICE_USER=1`). This is a
PRD-001 scope change with its own env flag, docs, and hook-semantics tests —
not migration work. Requires a PRD-001 amendment first.

### F9. PRD-004 steer-adopt flow — DESCOPE in the PRD (round-2 ruling)

`docs/PRD-004-rpc-task-surface.md` specifies a steer-adopt flow ("adopt
phrase → `kind: "adopted"` event + reniced PID; entry_appended stream shows
`spawned → adopted → terminal`") that was **never implemented** (no `adopt`
anywhere in src/). `entry_appended` is verified alive in 1.12
(`docs/json.md:122`), but there is no logged demand for the adopt surface.
Mark PRD-004 §adopt "deferred / not in 1.x release" instead of coding it
inside a migration release.

### Explicitly NOT freshly implemented (1.12 offers, extension declines)

- `registerPendingNamespace` — tools register synchronously in
  `session_start` (documented-supported location, extensions.md:1586).
- `directCallError`, `reachesTools`, `prepareLoadout` — the tools reach no
  other tools.
- `ctx.ui.setEditorComponent` — would globally replace pi's editor; the
  onTerminalInput path is the documented, working surface.
- Settings-based config ( alongside env vars) — feature expansion, not
  migration; deferred.

## 8. Review log

### Round 1 — verdict: CHANGES REQUIRED (all incorporated)
1. peerDependencies must stay `"*"` (packages.md convention; loader never
   enforces peer ranges) — §3.3 fixed, Q4 answered (no min-version field).
2. promptGuidelines bullets must name the tool — §3.2 fixed.
3. Splitter deletion approved; add coalesced-parity guard test — §7 F4.1.
4. §1.3 over-scoped: modified-arrow matching is a deliberate behavior change;
   keep free literals — §1.3 fixed, changelog note added, §7 F4.5 pins it.
5. Dead code: DockEditor + panel.ts are tests-only — §7 F5 (delete + port).
6. Fullscreen mouse guard worth doing, both halves — superseded by round 2.

### Round 2 — verdict: CHANGES REQUIRED, doc edits only; no round-3 needed
("with these four edits the analysis plus the two-commit §5 plan is ready to
implement") — all four incorporated:
1. F3 corrected: install-time enable is dead in all modes → delete, guard only
   the dispose-side disable; regular-mode mouse never enabled in production
   (verified: capturedTui only in factory, installDock called with no getTui,
   e2e wheel passes via harness injection, default tuiMode is fullscreen).
2. F1 corrected: shared TaskSummary + pid, drop origin/pgid; ok?/error? in the
   manage schema; error paths enumerated; codemode structuredContent rule
   cited.
3. §3.1/F1 re-worded: outputSchema/structuredContent shipped in 1.8, adopted
   late — not a 1.12 gate; checks must run against the 1.12 install.
4. F6–F9 rulings recorded: defer / include / defer(formally) / descope.
Advisor-verified independently across rounds: typecheck+173 tests green on
1.12.0; StdinBuffer one-sequence-per-event; keys.js CSI-u coverage;
TuiMainScreen mouse absence; no native pi background tasks; tests-only usage
of DockEditor/panel; dock-tui tests portable to unit level.
