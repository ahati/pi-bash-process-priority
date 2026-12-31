import test from "node:test";
import assert from "node:assert/strict";

// Dock keyboard input, exercised at the surviving surface (handleDockInput).
//
// pi 1.12 migration: the DockEditor host is gone — the live paths are
// ctx.ui.onTerminalInput (regular mode) and widget handleMouse (fullscreen).
// These tests port the regression coverage the editor tests used to provide:
// key sequences reach handleDockInput exactly as pi-tui's StdinBuffer emits
// them (one complete sequence per event).
//
// Key matching is matchesKey-only now: pi-tui 1.12 parses legacy CSI/SS3,
// Kitty CSI-u (press/repeat/release, alternate keys) and modifyOtherKeys
// natively. The old kittyArrow/regex fallbacks are gone — modified arrows
// deliberately do not navigate the dock (they are passed through when the
// dock is inactive, consumed-but-inert while it owns the keyboard).

import { DockController, handleDockInput, installDock } from "../src/ui/dock.ts";
import type { BgTask, TaskManagerApi } from "../src/types.ts";
import { createTaskManager } from "../src/registry.ts";

// ─── fixtures ────────────────────────────────────────────────────────────────

function makeTask(overrides: Partial<BgTask> = {}): BgTask {
	return {
		id: "task-1",
		command: "sleep 10",
		status: "running",
		pid: 123,
		pgid: 123,
		startedAt: 1700000000000,
		endedAt: null,
		exitCode: null,
		signal: null,
		logPath: "/tmp/test.log",
		origin: "bg_task",
		...overrides,
	};
}

/** Compact dock: N running tasks, dock mode entered, selection at `index`. */
function makeDockHarness(rows = 3, index = 0) {
	const tasks = Array.from({ length: rows }, (_, i) =>
		makeTask({ id: `task-${i + 1}`, command: `sleep ${i + 1}` }),
	);
	const controller = new DockController(() => tasks, () => tasks);
	assert.ok(controller.enterDock(), "dock must enter with tasks present");
	for (let i = 0; i < index; i++) controller.move(1);
	const getTui = () => ({ terminal: { rows: 40 }, requestRender() {} }) as never;
	return { tasks, controller, getTui };
}

/** Dock mode active but the task list vanished (auto-release territory). */
function makeEmptyDockHarness() {
	let tasks: BgTask[] = [makeTask()];
	const controller = new DockController(() => tasks, () => tasks);
	assert.ok(controller.enterDock());
	tasks = [];
	const getTui = () => ({ terminal: { rows: 40 }, requestRender() {} }) as never;
	return { controller, getTui };
}

// ─── navigation keys: kitty CSI-u ────────────────────────────────────────────

test("kitty protocol down arrow (CSI 1;1:1B) moves the dock selection down", () => {
	const { controller, getTui } = makeDockHarness(3, 0);
	const result = handleDockInput("\u001b[1;1:1B", {}, controller, undefined, getTui);
	assert.equal(result?.consume, true);
	assert.equal(controller.selectedIndex(), 1);
});

test("kitty protocol up arrow (CSI 1;1:1A) moves up", () => {
	const { controller, getTui } = makeDockHarness(3, 1);
	handleDockInput("\u001b[1;1:1A", {}, controller, undefined, getTui);
	assert.equal(controller.selectedIndex(), 0);
});

test("legacy CSI and SS3 down arrows still match", () => {
	for (const sequence of ["\x1b[B", "\x1bOB"]) {
		const { controller, getTui } = makeDockHarness(3, 0);
		const result = handleDockInput(sequence, {}, controller, undefined, getTui);
		assert.equal(result?.consume, true, `sequence: ${JSON.stringify(sequence)}`);
		assert.equal(controller.selectedIndex(), 1, `sequence: ${JSON.stringify(sequence)}`);
	}
});

test("up arrow on row 0 exits dock mode to the editor", () => {
	const { controller, getTui } = makeDockHarness(3, 0);
	const result = handleDockInput("\x1b[A", {}, controller, undefined, getTui);
	assert.equal(result?.consume, true);
	assert.equal(controller.inDock(), false);
});

test("up arrow on row > 0 moves selection up", () => {
	const { controller, getTui } = makeDockHarness(3, 1);
	handleDockInput("\x1b[A", {}, controller, undefined, getTui);
	assert.equal(controller.selectedIndex(), 0);
	assert.equal(controller.inDock(), true);
});

// ─── enter / escape ──────────────────────────────────────────────────────

test("enter (\\r) opens detail for the selected task and fires onOpenTask", () => {
	const { controller, getTui } = makeDockHarness(3, 0);
	const opened: string[] = [];
	const result = handleDockInput("\r", {}, controller, undefined, getTui, {
		onOpenTask: (task) => opened.push(task.id),
	});
	assert.equal(result?.consume, true);
	assert.deepEqual(opened, ["task-1"]);
	assert.equal(controller.isDetail(), true);
});

test("escape key (plain ESC byte) exits dock mode", () => {
	const { controller, getTui } = makeDockHarness(3, 0);
	const result = handleDockInput("\x1b", {}, controller, undefined, getTui);
	assert.equal(result?.consume, true);
	assert.equal(controller.inDock(), false);
});

test("kitty escape (CSI 27 u) exits dock mode", () => {
	const { controller, getTui } = makeDockHarness(3, 0);
	const result = handleDockInput("\u001b[27u", {}, controller, undefined, getTui);
	assert.equal(result?.consume, true);
	assert.equal(controller.inDock(), false);
});

// ─── release events and pass-through ───────────────────────────────────

test("kitty key release (modifier :3) is a no-op, not a navigation key", () => {
	const { controller, getTui } = makeDockHarness(3, 1);
	const result = handleDockInput("\u001b[27;1:3u", {}, controller, undefined, getTui);
	assert.equal(result, undefined, "release events must not be consumed");
	assert.equal(controller.inDock(), true, "dock mode must survive a release event");
	assert.equal(controller.selectedIndex(), 1, "selection must not move on release");
});

test("typed key is not swallowed when dock rows vanished (auto-release, no Esc needed)", () => {
	const { controller, getTui } = makeEmptyDockHarness();
	const result = handleDockInput("x", {}, controller, undefined, getTui);
	assert.equal(result, undefined, "the keystroke must reach the real editor");
	assert.equal(controller.inDock(), false, "dock mode must be released");
});

test("modified arrows do not enter the dock from an empty editor (pass-through)", () => {
	const tasks = [makeTask()];
	const controller = new DockController(() => tasks, () => tasks);
	const getTui = () => ({ terminal: { rows: 40 }, requestRender() {} }) as never;
	// ctrl+down (kitty/legacy modified form) on an empty editor, dock inactive:
	// must reach the editor (undefined), not enter dock mode.
	assert.equal(handleDockInput("\x1b[1;5B", { getEditorText: () => "" }, controller, undefined, getTui), undefined);
	assert.equal(controller.inDock(), false);
});

test("modified arrows do not navigate while the dock owns the keyboard", () => {
	const { controller, getTui } = makeDockHarness(3, 1);
	const result = handleDockInput("\x1b[1;5A", {}, controller, undefined, getTui);
	// Consumed (dock mode swallows keys it does not handle) but inert: the
	// selection must not move — that is the deliberate behavior change from
	// dropping the kittyArrow fallback.
	assert.equal(result?.consume, true);
	assert.equal(controller.selectedIndex(), 1);
});

// ─── dispose-side mouse release (F3 guard) ────────────────────────────────

test("dispose disables mouse reporting for a plain (main-screen) TUI", () => {
	const registry: TaskManagerApi = createTaskManager({
		logDir: "/tmp/bg-dock-input-tests",
		killGraceMs: 100,
		logBytes: 4096,
		maxFinished: 10,
	});
	const writes: string[] = [];
	const plainTui = {
		requestRender() {},
		terminal: { write(data: string) { writes.push(data); } },
	};
	const ui = {
		setWidget(_key: string, _content: unknown, _options?: unknown) {},
		notify() {},
	};
	const ctx = { ui, mode: "tui", hasUI: true } as unknown as Parameters<typeof installDock>[0];
	const controller = new DockController(() => [], () => []);
	const dock = installDock(ctx, registry, controller, { getTui: () => plainTui as never });
	writes.length = 0; // ignore any setup-time renders
	dock.dispose();
	assert.ok(
		writes.some((w) => w.includes("\x1b[?1000l")),
		"plain TUI must get the mouse-disable sequence",
	);
});

test("dispose does not touch mouse state for a fullscreen (viewport) TUI", () => {
	const registry: TaskManagerApi = createTaskManager({
		logDir: "/tmp/bg-dock-input-tests",
		killGraceMs: 100,
		logBytes: 4096,
		maxFinished: 10,
	});
	const writes: string[] = [];
	const fullscreenTui = {
		requestRender() {},
		// pi-tui marks TuiAltScreen with a symbol-keyed VIEWPORT_TUI brand.
		[Symbol.for("@earendil-works/pi-tui/viewport")]: true,
		terminal: { write(data: string) { writes.push(data); } },
	};
	const ui = {
		setWidget(_key: string, _content: unknown, _options?: unknown) {},
		notify() {},
	};
	const ctx = { ui, mode: "tui", hasUI: true } as unknown as Parameters<typeof installDock>[0];
	const controller = new DockController(() => [], () => []);
	const dock = installDock(ctx, registry, controller, { getTui: () => fullscreenTui as never });
	writes.length = 0;
	dock.dispose();
	assert.equal(writes.length, 0, "viewport TUI owns its own mouse lifecycle");
});
