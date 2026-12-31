# Changelog

## [Unreleased]

### Changed

- Background-task notifications now render as **tool-style cards**: same
  recipe as pi's tool result blocks (`Box(1, 1, bgFn)` painted with
  `toolSuccessBg` / `toolErrorBg` / `toolPendingBg` by task status).
  Collapsed (default) the card is the single status header line with a dim
  `key for details` hint (`app.tools.expand`); expanding shows command,
  duration/clocks, outcome, origin, output path and the last 8 log lines.
  Replaces the previous collapsed 2-line notice + expandable detail view.
  (`src/ui/notification.ts`)
- Background-task completion notifications are now delivered with
  `deliverAs: "steer"` (+ `triggerTurn: true`) instead of `followUp`: the
  notice lands **as the task finishes** — after the current assistant
  message's tool calls, before the next LLM call — instead of waiting for
  the whole agent run to stop; idle sessions still wake immediately.
  Still-running pings remain `followUp` + `triggerTurn: false` (never
  hijack a turn). Notification emission extracted to `src/notify.ts`
  (delivery contract pinned by `tests/notify.test.ts`).

## [0.1.0] - 2026-12-31

Target pi **≥ 1.12.0**; no backward compatibility. Re-verified end to end
against `@earendil-works/pi-coding-agent` 1.12.0 / `@earendil-works/pi-tui`
1.12.0 (typecheck, unit tests, RPC smoke). See
[`docs/PI-1.12-MIGRATION-ANALYSIS.md`](docs/PI-1.12-MIGRATION-ANALYSIS.md).

### Added

- Structured tool output (pi ≥ 1.12 `outputSchema`/`structuredContent`):
  `background_task` returns a task snapshot and `manage_background_task`
  returns per-action payloads (`tasks`/`task`/`logs`/`killed`/`inputSent`, or
  `ok: false` + `error` on failures); codemode scripts receive the structured
  payload instead of parsing text. Snapshots deliberately exclude internal
  fields (`pgid`, `origin`). Registry throws (e.g. killing a finished task)
  are returned as error results so structured content survives.
- Tool-named `promptGuidelines` bullets for both tools (the default system
  prompt appends guidelines flat, so each bullet names its tool).

### Changed

- Development dependency on `@earendil-works/pi-coding-agent` is now `^1.12.0`
  (peer dependency stays `"*"`, per pi's package convention). README documents
  the pi ≥ 1.12 floor.
- Key handling in the dock is now `matchesKey`-only: pi-tui 1.12 natively
  parses legacy CSI/SS3, Kitty CSI-u (press/repeat/release, alternate keys)
  and xterm `modifyOtherKeys`. **Behavior change:** modified arrows
  (ctrl/alt/shift + arrow, e.g. `ctrl+up`) no longer navigate the dock —
  they reach the editor when the dock is inactive and are inert while the
  dock owns the keyboard. Plain arrows are unchanged.
- `/tasks` is the sole command entry point; the `/bg-tasks` alias promised in
  the header comment was never registered and is now formally dropped
  (PRD-005 G8/N3).
- PRD "verified against" headers refreshed to pi 1.12.0.

### Removed

- The pi-tui 1.4–1.6 coalesced-mouse-input workaround
  (`installMouseInputSplitter` monkey-patch and `splitCoalescedMouseInput`):
  pi-tui's `StdinBuffer` emits one complete sequence per input event since
  long before 1.12, so nothing downstream needs splitting.
- Dead pre-widget code: `DockEditor` (`src/dock-editor.ts`) and `TasksPanel`
  (`src/ui/panel.ts`) were referenced only by their own tests and are deleted
  with them; their behavioral coverage is preserved in
  `tests/dock-input.test.ts` at the surviving `handleDockInput` surface.
- The install-time `enableTerminalMouse` call: it never executed (the TUI is
  only captured at first render), so regular-mode mouse reporting was never
  enabled in production. Fullscreen mode (the default `tuiMode` in pi 1.12)
  is unaffected — `TuiAltScreen` owns mouse reporting and dispatches
  normalized events to the dock widget. The dispose-side mouse disable is now
  skipped for fullscreen TUIs so pi's own mouse lifecycle stays paired.

### Fixed

- `dispose()` no longer writes the mouse-disable sequence while a fullscreen
  (viewport) TUI is active, which would desync `TuiAltScreen`'s mouse state
  until its next re-enable.

## [0.0.1] - 2026-11-21

### Added

- Foreground priority: model-issued `bash` commands are rewritten through a `tool_call` hook to run under `nice`, with a one-time probe and a fail-open fallback.
- Background task tools: `background_task`/`backgroundTask` and `manage_background_task`/`manageBackgroundTask`, with tail-capped logs, `nice`/`ionice` priorities, kill and stdin control, and follow-up notifications.
- Background task UI: the below-editor dock, the expanded single-scroll task page with mouse/keyboard navigation and drag resize, the `/tasks` command, and a custom notification renderer.
- Session replay: `bg-task-state` entries rebuild the task list after resume, fork, or `/tree` navigation.

### Changed

- Support Pi 1.6.0: extension components follow the `render(): readonly string[]` contract, and the development dependency on `@earendil-works/pi-coding-agent` is now `^1.6.0`.
- Tool parameter schemas remain compatible with Pi 1.5+ validation on `@earendil-works/pi-schema`.
- Keep the `pi-tui` coalesced-mouse-input workaround, which is still required in 1.6.0.

### Fixed

- Each task transition appends exactly one `bg-task-state` entry; the terminal notification no longer duplicates the terminal entry.
