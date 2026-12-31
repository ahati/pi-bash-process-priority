import test from "node:test";
import assert from "node:assert/strict";

import {
	notificationXml,
	sendStillRunningNotification,
	sendTerminalNotification,
	type NotificationApi,
} from "../src/notify.ts";
import type { BgNotificationDetails, BgTask } from "../src/types.ts";

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface SendCall {
	message: { customType: string; content: string; display?: boolean; details: unknown };
	options: { deliverAs?: string; triggerTurn?: boolean };
}

function harness(): { pi: NotificationApi; calls: SendCall[] } {
	const calls: SendCall[] = [];
	const pi: NotificationApi = {
		sendMessage: (message, options) => {
			calls.push({
				message: message as SendCall["message"],
				options: (options ?? {}) as SendCall["options"],
			});
		},
	};
	return { pi, calls };
}

function makeTask(overrides: Partial<BgTask> = {}): BgTask {
	const startedAt = 1_700_000_000_000;
	return {
		id: "task-9",
		command: "sleep 5 && echo done",
		origin: "bg_task",
		status: "completed",
		pid: 4242,
		pgid: 4242,
		startedAt,
		endedAt: startedAt + 5_000,
		exitCode: 0,
		signal: null,
		logPath: "/tmp/pi-bg-tasks/task-9.log",
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Terminal notification — the §7.10 delivery contract
// ---------------------------------------------------------------------------

test("terminal notification is delivered steer with idle wake-up", () => {
	const { pi, calls } = harness();
	sendTerminalNotification(pi, makeTask());

	assert.equal(calls.length, 1);
	const { message, options } = calls[0]!;

	// steer: lands as the task finishes — after the current assistant
	// message's tool calls, before the next LLM call — not at end-of-run.
	assert.equal(options.deliverAs, "steer");
	// triggerTurn: true wakes an idle session immediately.
	assert.equal(options.triggerTurn, true);

	assert.equal(message.customType, "bg-task-notification");
	assert.equal(message.display, true);
});

test("terminal notification payload carries the §7.6 XML and details", () => {
	const { pi, calls } = harness();
	sendTerminalNotification(pi, makeTask());

	const { message } = calls[0]!;
	assert.ok(message.content.includes("<background-task-notification>"));
	assert.ok(message.content.includes("<task-id>task-9</task-id>"));
	assert.ok(message.content.includes("<task-name>sleep 5 &amp;&amp; echo done</task-name>"));
	assert.ok(message.content.includes("<status>completed</status>"));
	assert.ok(message.content.includes("<exit-code>0</exit-code>"));
	assert.ok(message.content.includes("<output-file>/tmp/pi-bg-tasks/task-9.log</output-file>"));
	assert.ok(message.content.includes("(exit 0)"));
	assert.ok(message.content.endsWith("</background-task-notification>"));

	const details = message.details as BgNotificationDetails;
	assert.equal(details.kind, "terminal");
	assert.equal(details.task.id, "task-9");
	// formatDuration(5000) floors to whole seconds.
	assert.equal(details.durationText, "5s");
});

test("failed task keeps steer delivery with failure detail in the XML", () => {
	const { pi, calls } = harness();
	sendTerminalNotification(pi, makeTask({ status: "failed", exitCode: 3, reason: undefined }));

	const { options, message } = calls[0]!;
	assert.equal(options.deliverAs, "steer");
	assert.ok(message.content.includes("<status>failed</status>"));
	assert.ok(message.content.includes("<exit-code>3</exit-code>"));
});

// ---------------------------------------------------------------------------
// Still-running notification — deliberately calmer delivery
// ---------------------------------------------------------------------------

test("still-running notification stays followUp without wake-up", () => {
	const { pi, calls } = harness();
	const running = makeTask({ status: "running", endedAt: null, exitCode: null });
	sendStillRunningNotification(pi, running, 30);

	assert.equal(calls.length, 1);
	const { message, options } = calls[0]!;

	// FYI ping: never hijacks a streaming turn, never wakes an idle session.
	assert.equal(options.deliverAs, "followUp");
	assert.equal(options.triggerTurn, false);

	assert.equal(message.customType, "bg-task-notification");
	assert.equal(message.display, true);
	assert.ok(
		message.content.startsWith("Background command is still running after 30s: sleep 5 && echo done"),
	);

	const details = message.details as BgNotificationDetails;
	assert.equal(details.kind, "still-running");
	assert.equal(details.elapsedSeconds, 30);
	assert.equal(typeof details.startedClock, "string");
	assert.ok((details.startedClock ?? "").length > 0);
});

// ---------------------------------------------------------------------------
// Fail-open guarantees
// ---------------------------------------------------------------------------

test("terminal notification survives a throwing sendMessage", () => {
	const pi: NotificationApi = {
		sendMessage: () => {
			throw new Error("session shutting down");
		},
	};
	// Notification failures must never break the task lifecycle (PRD-004 FR-3).
	assert.doesNotThrow(() => sendTerminalNotification(pi, makeTask()));
});

test("still-running notification survives a throwing sendMessage", () => {
	const pi: NotificationApi = {
		sendMessage: () => {
			throw new Error("session shutting down");
		},
	};
	assert.doesNotThrow(() => sendStillRunningNotification(pi, makeTask({ status: "running" }), 15));
});

// ---------------------------------------------------------------------------
// XML hygiene
// ---------------------------------------------------------------------------

test("notification XML escapes XML-unsafe task fields", () => {
	const task = makeTask({
		name: 'deploy <prod> & "roll"',
		reason: "killed <by> user",
	});
	const xml = notificationXml(task);

	assert.ok(xml.includes("<task-name>deploy &lt;prod&gt; &amp; \"roll\"</task-name>"));
	assert.ok(xml.includes("<reason>killed &lt;by&gt; user</reason>"));
	assert.ok(!xml.includes("<prod>"));
	// The summary line interpolates the name twice (quoted) — both escaped.
	assert.ok(!/<summary>[^<]*<prod>/.test(xml));
});
