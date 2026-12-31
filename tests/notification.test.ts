import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseNotificationXml, renderBgNotification } from "../src/ui/notification.ts";
import type { BgNotificationDetails } from "../src/types.ts";

const XML = `<background-task-notification>
  <task-id>task-1</task-id>
  <task-name>long wait</task-name>
  <origin>bg_task</origin>
  <status>completed</status>
  <exit-code>0</exit-code>
  <output-file>/tmp/task-1.log</output-file>
  <summary>Background task "long wait" completed (exit 0)</summary>
</background-task-notification>`;

// bg captures the token so tests can assert which tool background painted the card.
const bgTokens: string[] = [];
const THEME = {
	fg: (_c: string, t: string) => t,
	bold: (t: string) => t,
	bg: (c: string, t: string) => {
		bgTokens.push(c);
		return t;
	},
};

function makeDetails(overrides: Partial<Extract<BgNotificationDetails["task"], object>> = {}): BgNotificationDetails {
	return {
		kind: "terminal",
		task: {
			id: "task-1",
			command: "sleep 120",
			origin: "bg_task",
			status: "completed",
			pid: 1,
			pgid: 1,
			startedAt: 0,
			endedAt: 120000,
			exitCode: 0,
			signal: null,
			logPath: "/tmp/t1.log",
			...overrides,
		},
	};
}

test("parseNotificationXml extracts fields", () => {
	const parsed = parseNotificationXml(XML);
	assert.equal(parsed?.taskId, "task-1");
	assert.equal(parsed?.taskName, "long wait");
	assert.equal(parsed?.status, "completed");
	assert.equal(parsed?.exitCode, 0);
	assert.equal(parseNotificationXml("<other/>"), undefined);
});

test("renderer: collapsed card is the single status header with expand hint", () => {
	const component = renderBgNotification(
		{ content: XML, details: makeDetails() },
		{ expanded: false, keyText: () => "ctrl+o" },
		THEME as never,
	);
	const rendered = component!.render(200).join("\n");
	assert.match(rendered, /Background task completed — task-1/);
	assert.match(rendered, /· ctrl\+o for details/);
	// Everything else lives in the expanded view.
	assert.doesNotMatch(rendered, /Command:/);
	assert.doesNotMatch(rendered, /Ran:/);
	assert.doesNotMatch(rendered, /Outcome:/);
	assert.doesNotMatch(rendered, /Origin:/);
	assert.doesNotMatch(rendered, /Output:/);
});

test("renderer: collapsed card without keyText omits the hint, not the header", () => {
	const rendered = renderBgNotification(
		{ content: XML, details: makeDetails() },
		{ expanded: false },
		THEME as never,
	)!
		.render(200)
		.join("\n");
	assert.match(rendered, /Background task completed — task-1/);
	assert.doesNotMatch(rendered, /for details/);
});

test("renderer: expanded card shows command, clocks, outcome, origin, output", () => {
	const rendered = renderBgNotification(
		{ content: XML, details: makeDetails() },
		{ expanded: true, keyText: () => "ctrl+o" },
		THEME as never,
	)!
		.render(200)
		.join("\n");
	assert.match(rendered, /Background task completed — task-1/);
	assert.match(rendered, /Command:\s+\$\s+sleep 120/);
	assert.match(rendered, /Ran:\s+2m 00s · started/);
	assert.match(rendered, /Outcome:\s+exit 0/);
	assert.match(rendered, /Origin:\s+bg_task/);
	assert.match(rendered, /Output:\s+\/tmp\/t1\.log/);
	// No expand hint in the expanded view.
	assert.doesNotMatch(rendered, /for details/);
});

test("renderer: expanded card prints the last 8 log lines; collapsed prints none", () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-bg-notify-"));
	const logPath = join(dir, "task-1.log");
	writeFileSync(
		logPath,
		"drop line 1\ndrop line 2\nkeep 3\nkeep 4\nkeep 5\nkeep 6\nkeep 7\nkeep 8\nkeep 9\nfinal result B\n",
	);
	try {
		const details = makeDetails({ logPath });
		const collapsed = renderBgNotification(
			{ content: XML, details },
			{ expanded: false, keyText: () => "ctrl+o" },
			THEME as never,
		)!
			.render(200)
			.join("\n");
		assert.doesNotMatch(collapsed, /keep 3/);
		assert.doesNotMatch(collapsed, /final result B/);

		const expanded = renderBgNotification(
			{ content: XML, details },
			{ expanded: true, keyText: () => "ctrl+o" },
			THEME as never,
		)!
			.render(200)
			.join("\n");
		assert.match(expanded, /keep 3/);
		assert.match(expanded, /final result B/);
		assert.doesNotMatch(expanded, /drop line 1/);
		assert.doesNotMatch(expanded, /drop line 2/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("renderer: paints the toolSuccessBg background for completed tasks", () => {
	bgTokens.length = 0;
	const component = renderBgNotification(
		{ content: XML, details: makeDetails() },
		{ expanded: false, keyText: () => "ctrl+o" },
		THEME as never,
	);
	const lines = component!.render(200);
	assert.ok(lines.length > 0);
	assert.ok(bgTokens.length >= lines.length, "every painted line carries the bg token");
	assert.ok(bgTokens.every((token) => token === "toolSuccessBg"));
});

test("renderer: paints the toolErrorBg background for failed tasks", () => {
	bgTokens.length = 0;
	const details = makeDetails({ status: "failed", exitCode: 3 });
	const component = renderBgNotification(
		{ content: XML, details },
		{ expanded: false, keyText: () => "ctrl+o" },
		THEME as never,
	);
	component!.render(200);
	assert.ok(bgTokens.length > 0);
	assert.ok(bgTokens.every((token) => token === "toolErrorBg"));
});

test("renderer: XML fallback collapses to the header and expands to details", () => {
	const collapsed = renderBgNotification(
		{ content: XML },
		{ expanded: false, keyText: () => "ctrl+o" },
		THEME as never,
	)!
		.render(200)
		.join("\n");
	assert.match(collapsed, /Background task completed — task-1/);
	assert.doesNotMatch(collapsed, /Command:/);
	assert.doesNotMatch(collapsed, /long wait/);

	const expanded = renderBgNotification(
		{ content: XML },
		{ expanded: true, keyText: () => "ctrl+o" },
		THEME as never,
	)!
		.render(200)
		.join("\n");
	assert.match(expanded, /Command:\s+\$\s+long wait/);
	assert.match(expanded, /Outcome:\s+exit 0/);
	assert.match(expanded, /Output:\s+\/tmp\/task-1\.log/);
});

test("renderer: killed notice from XML fallback shows signal when expanded", () => {
	const killedXml = XML.replace("<status>completed</status>", "<status>killed</status>").replace(
		"<exit-code>0</exit-code>",
		"<signal>SIGTERM</signal>",
	);
	const expanded = renderBgNotification(
		{ content: killedXml },
		{ expanded: true, keyText: () => "ctrl+o" },
		THEME as never,
	)!
		.render(200)
		.join("\n");
	assert.match(expanded, /killed — task-1/);
	assert.match(expanded, /SIGTERM/);
});

test("renderer: still-running kind renders the pending card", () => {
	bgTokens.length = 0;
	const details: BgNotificationDetails = {
		kind: "still-running",
		task: {
			id: "task-2",
			command: "sleep 300",
			origin: "bg_task",
			status: "running",
			pid: 2,
			pgid: 2,
			startedAt: 0,
			endedAt: null,
			exitCode: null,
			signal: null,
			logPath: "/tmp/t2.log",
		},
		elapsedSeconds: 30,
	};
	const component = renderBgNotification(
		{ content: "still running", details },
		{ expanded: false, keyText: () => "ctrl+o" },
		THEME as never,
	);
	const rendered = component!.render(200).join("\n");
	assert.match(rendered, /still running after 30s/);
	assert.ok(bgTokens.every((token) => token === "toolPendingBg"));
});

test("renderer: foreign content returns undefined (default rendering)", () => {
	assert.equal(renderBgNotification({ content: "unrelated" }, { expanded: false }, THEME as never), undefined);
});
