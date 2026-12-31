/**
 * Background-task notification emission (PRD-003 §7.6 / §7.10).
 *
 * Delivery contract:
 *   - terminal     → `deliverAs: "steer"`, `triggerTurn: true`. The notice
 *     lands as the task finishes — after the current assistant message's
 *     tool calls, before the next LLM call — instead of waiting for the
 *     whole agent run to stop; an idle session is woken immediately.
 *   - still-running → `deliverAs: "followUp"`, `triggerTurn: false`. FYI
 *     ping that never hijacks a turn or wakes an idle session.
 *
 * Fail-open: notification failures must never affect task execution
 * (PRD-004 FR-3), so every send is wrapped and traced via debugLog.
 */

import { debugLog, debugLogError } from "./debug.ts";
import { formatDuration } from "./ui/format.ts";
import type { BgNotificationDetails, BgTask } from "./types.ts";

/**
 * Minimal structural view of the pi extension API used here. Stays
 * compatible with `ExtensionAPI["sendMessage"]` while keeping the module
 * unit-testable without the full package types.
 */
export interface NotificationApi {
	sendMessage: (
		message: { customType: string; content: string; display: boolean; details?: unknown },
		options?: { deliverAs?: "steer" | "followUp" | "nextTurn"; triggerTurn?: boolean },
	) => unknown;
}

function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** §7.6 model-facing notification body. */
export function notificationXml(task: BgTask): string {
	const lines = [
		"<background-task-notification>",
		`  <task-id>${task.id}</task-id>`,
		`  <task-name>${escapeXml(task.name ?? task.command)}</task-name>`,
		`  <origin>${task.origin}</origin>`,
		`  <status>${task.status}</status>`,
	];
	if (task.exitCode !== null && task.exitCode !== undefined) lines.push(`  <exit-code>${task.exitCode}</exit-code>`);
	if (task.signal) lines.push(`  <signal>${task.signal}</signal>`);
	if (task.reason) lines.push(`  <reason>${escapeXml(task.reason)}</reason>`);
	lines.push(`  <output-file>${escapeXml(task.logPath)}</output-file>`);
	const detail = task.signal
		? `signal ${task.signal}`
		: task.exitCode !== null && task.exitCode !== undefined
			? `exit ${task.exitCode}`
			: task.status;
	lines.push(`  <summary>${escapeXml(`Background task "${task.name ?? task.command}" ${task.status} (${detail})`)}</summary>`);
	lines.push("</background-task-notification>");
	return lines.join("\n");
}

/**
 * Terminal completion notice — steer: delivered as the task finishes, not
 * at end-of-run (followUp waited for the whole agent run to stop).
 * `triggerTurn: true` preserves immediate wake-up for idle sessions.
 */
export function sendTerminalNotification(pi: NotificationApi, task: BgTask): void {
	const details: BgNotificationDetails = {
		kind: "terminal",
		task,
		durationText: task.endedAt ? formatDuration(Math.max(0, task.endedAt - task.startedAt)) : undefined,
	};
	debugLog("sendMessage:steer", { id: task.id, status: task.status });
	try {
		pi.sendMessage(
			{
				customType: "bg-task-notification",
				content: notificationXml(task),
				display: true,
				details,
			},
			{ deliverAs: "steer", triggerTurn: true },
		);
		debugLog("sendMessage:steer returned", task.id);
	} catch (error) {
		debugLogError("sendMessage:steer threw", error);
	}
}

/** Still-running FYI — followUp without wake-up: never hijacks a turn. */
export function sendStillRunningNotification(pi: NotificationApi, task: BgTask, elapsedSeconds: number): void {
	const details: BgNotificationDetails = {
		kind: "still-running",
		task,
		elapsedSeconds,
		startedClock: new Date(task.startedAt).toLocaleTimeString(),
	};
	debugLog("sendMessage:followUp", { id: task.id, elapsedSeconds });
	try {
		pi.sendMessage(
			{
				customType: "bg-task-notification",
				content: `Background command is still running after ${elapsedSeconds}s: ${task.command}`,
				display: true,
				details,
			},
			{ deliverAs: "followUp", triggerTurn: false },
		);
		debugLog("sendMessage:followUp returned", task.id);
	} catch (error) {
		debugLogError("sendMessage:followUp threw", error);
	}
}
