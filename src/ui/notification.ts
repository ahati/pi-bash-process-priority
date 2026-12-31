/**
 * Transcript renderer for `bg-task-notification` custom messages (PRD-003
 * §7.10 / PRD-004 v3.1). Registered via pi.registerMessageRenderer; prefers
 * the structured `details` payload and falls back to parsing the XML
 * `content` when details were lost in transport (e.g. through the agent
 * followUp queue). Field-test finding: wakes were delivered as injected
 * turns but the styled notice never rendered (0/6) — this fallback makes
 * the rendered line deterministic. Only returns undefined when the message
 * is not ours to render at all.
 *
 * Rendering mirrors pi's tool-result cards (src custom-message.ts /
 * tool-execution.ts): when a custom renderer returns a component, pi adds
 * it directly and skips its own `customMessageBg` box, so the renderer
 * owns styling. We build `Box(1, 1, bgFn)` painted with the status-colored
 * tool background token — `toolSuccessBg` / `toolErrorBg` /
 * `toolPendingBg` — so notifications read like the tool cards they
 * announce.
 *
 * Collapsed (default) the card is the single status header line (plus a
 * dim `key for details` hint); expanded (the transcript's
 * `app.tools.expand` keybinding) it shows command, duration/clocks,
 * outcome, origin, output path and the last 8 log lines.
 */

import { existsSync, readFileSync } from "node:fs";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { Box, Text } from "@earendil-works/pi-tui";
import type { BgNotificationDetails, BgTaskStatus } from "../types.ts";
import {
	formatClock,
	formatDuration,
	RULE_CHAR,
	singleLine,
	statusGlyph,
	statusWord,
	terminalStatusLabel,
} from "./format.ts";

interface ParsedNotice {
	taskId: string;
	taskName: string;
	status: BgTaskStatus;
	exitCode?: number;
	signal?: string;
	reason?: string;
	outputFile?: string;
}

/** Minimal extractor for our own §7.6 XML — tolerant of missing fields. */
export function parseNotificationXml(content: string): ParsedNotice | undefined {
	if (!content.includes("background-task-notification")) return undefined;
	const tag = (name: string): string | undefined => {
		const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(content);
		return m?.[1]?.trim();
	};
	const taskId = tag("task-id");
	if (!taskId) return undefined;
	const status = (tag("status") ?? "completed") as BgTaskStatus;
	const exitCodeRaw = tag("exit-code");
	return {
		taskId,
		taskName: tag("task-name") ?? taskId,
		status,
		exitCode: exitCodeRaw !== undefined && exitCodeRaw !== "" ? Number(exitCodeRaw) : undefined,
		signal: tag("signal"),
		reason: tag("reason"),
		outputFile: tag("output-file"),
	};
}

/** Tool-card background token for a notification (matches tool-execution.ts). */
function bgTokenForStatus(status: BgTaskStatus): "toolSuccessBg" | "toolErrorBg" | "toolPendingBg" {
	if (status === "running") return "toolPendingBg";
	if (status === "failed" || status === "killed") return "toolErrorBg";
	return "toolSuccessBg";
}

/** Best-effort last non-empty lines of a log file (tool-result style output tail). */
function logTailLines(logPath: string | undefined, maxLines: number): string[] {
	try {
		if (!logPath || !existsSync(logPath)) return [];
		const raw = readFileSync(logPath, "utf8");
		return raw
			.trimEnd()
			.split("\n")
			.filter((line) => line.trim().length > 0)
			.slice(-maxLines);
	} catch {
		return [];
	}
}

/** Full-detail card lines for a terminal notification (width-free; Text wraps). */
function terminalCardLines(
	details: BgNotificationDetails,
	theme: Theme,
	expanded: boolean,
	expandKey: string | undefined,
): string[] {
	const task = details.task;

	const isSuccess = task.status === "completed";
	const isError = task.status === "failed";
	const glyph = statusGlyph(task.status);
	const color = isSuccess ? "success" : isError ? "error" : "dim";

	const startedClock = details.startedClock ?? formatClock(task.startedAt);
	const endedClock = task.endedAt !== null ? formatClock(task.endedAt) : "now";
	const duration =
		details.durationText ??
		(task.endedAt !== null ? formatDuration(task.endedAt - task.startedAt) : formatDuration(0));
	const outcome =
		task.status === "failed"
			? terminalStatusLabel(task) || "failed"
			: task.status === "killed"
				? task.reason ?? terminalStatusLabel(task) ?? "killed"
				: terminalStatusLabel(task) || "completed";

	const icon = theme.fg(color as ThemeColor, glyph);
	const headerTitle = theme.fg("toolTitle", theme.bold("Background task"));
	const status = theme.fg(color as ThemeColor, statusWord(task.status));
	const id = theme.bold(task.id);

	const label = (text: string) => theme.fg("dim", text);
	const prompt = theme.fg("toolTitle", theme.bold("$"));
	const cmd = theme.fg("accent", singleLine(task.command));
	const muted = (text: string) => theme.fg("muted", text);
	const dim = (text: string) => theme.fg("dim", text);

	const header = `${icon} ${headerTitle} ${status} — ${id}`;

	// Collapsed: the status header is enough — details live behind ctrl+o.
	if (!expanded) {
		return [expandKey ? `${header}  ${dim(`· ${expandKey} for details`)}` : header];
	}

	const lines = [
		header,
		`  ${label("Command: ")}${prompt} ${cmd}`,
		`  ${label("Ran:      ")}${muted(`${duration} · started ${startedClock} · ended ${endedClock}`)}`,
		`  ${label("Outcome:  ")}${muted(outcome)}`,
		`  ${label("Origin:   ")}${dim(task.origin)}`,
		`  ${label("Output:   ")}${dim(task.logPath)}`,
	];

	const tailLines = logTailLines(task.logPath, 8);
	if (tailLines.length > 0) {
		const rule = theme.fg("dim", RULE_CHAR.repeat(40));
		lines.push(`  ${rule}`);
		for (const line of tailLines) {
			lines.push(`  ${theme.fg("toolOutput", singleLine(line))}`);
		}
	}

	return lines;
}

/** Compact still-running lines (painted with the pending tool background). */
function stillRunningLines(details: BgNotificationDetails, theme: Theme): string[] {
	const task = details.task;
	const elapsed = details.elapsedSeconds ?? 0;
	const icon = theme.fg("warning", "⏾");
	const id = theme.bold(task.id);
	const status = theme.fg("warning", `still running after ${elapsed}s`);
	const prompt = theme.fg("toolTitle", theme.bold("$"));
	const cmd = theme.fg("accent", singleLine(task.command));
	return [`${icon} ${id} ${status}`, `  ⎿ ${prompt} ${cmd}`];
}

/** Card lines from §7.6 XML when the structured details payload was lost. */
function fallbackCardLines(
	parsed: ParsedNotice,
	theme: Theme,
	expanded: boolean,
	expandKey: string | undefined,
): string[] {
	const isSuccess = parsed.status === "completed";
	const isError = parsed.status === "failed";
	const glyph = statusGlyph(parsed.status);
	const color = isSuccess ? "success" : isError ? "error" : "dim";

	const icon = theme.fg(color as ThemeColor, glyph);
	const headerTitle = theme.fg("toolTitle", theme.bold("Background task"));
	const status = theme.fg(color as ThemeColor, statusWord(parsed.status));
	const id = theme.bold(parsed.taskId);

	const label = (text: string) => theme.fg("dim", text);
	const prompt = theme.fg("toolTitle", theme.bold("$"));
	const cmd = theme.fg("accent", singleLine(parsed.taskName));
	const muted = (text: string) => theme.fg("muted", text);

	const metaParts: string[] = [];
	if (parsed.exitCode !== undefined) metaParts.push(`exit ${parsed.exitCode}`);
	if (parsed.signal) metaParts.push(parsed.signal);
	if (parsed.reason) metaParts.push(parsed.reason);

	const header = `${icon} ${headerTitle} ${status} — ${id}`;

	// Collapsed: header only — details live behind ctrl+o (§ terminal path).
	if (!expanded) {
		return [expandKey ? `${header}  ${theme.fg("dim", `· ${expandKey} for details`)}` : header];
	}

	const lines = [
		header,
		`  ${label("Command: ")}${prompt} ${cmd}`,
	];
	if (metaParts.length > 0) {
		lines.push(`  ${label("Outcome:  ")}${muted(metaParts.join(" · "))}`);
	}
	if (parsed.outputFile) {
		lines.push(`  ${label("Output:   ")}${muted(parsed.outputFile)}`);
		for (const line of logTailLines(parsed.outputFile, 8)) {
			lines.push(`  ${theme.fg("toolOutput", singleLine(line))}`);
		}
	}
	return lines;
}

/**
 * Build the notification card: status-colored background like pi's tool
 * result cards, full detail content inline (no expansion step).
 */
export function notificationComponent(
	details: BgNotificationDetails | undefined,
	content: string,
	options: { expanded: boolean; keyText?: (keybinding: "app.tools.expand") => string },
	theme: Theme,
): Component {
	const expanded = options.expanded === true;
	const expandKey = options.keyText?.("app.tools.expand");

	let lines: string[];
	let bgToken: "toolSuccessBg" | "toolErrorBg" | "toolPendingBg";

	if (details && details.task) {
		bgToken = bgTokenForStatus(
			details.kind === "still-running" ? "running" : details.task.status,
		);
		lines =
			details.kind === "still-running"
				? stillRunningLines(details, theme)
				: terminalCardLines(details, theme, expanded, expandKey);
	} else {
		const parsed = parseNotificationXml(content) ?? {
			taskId: "task-?",
			taskName: content.trim() || "unknown",
			status: "completed" as BgTaskStatus,
		};
		bgToken = bgTokenForStatus(parsed.status);
		lines = fallbackCardLines(parsed, theme, expanded, expandKey);
	}

	const box = new Box(1, 1, (text) => theme.bg(bgToken, text));
	box.addChild(new Text(lines.join("\n"), 0, 0));
	return box;
}

/** The MessageRenderer for "bg-task-notification" custom messages. */
export function renderBgNotification(
	message: { content?: unknown; details?: unknown },
	options: { expanded: boolean; keyText?: (keybinding: "app.tools.expand") => string },
	theme: Theme,
): Component | undefined {
	const content = typeof message.content === "string" ? message.content : "";
	const details = (message.details ?? undefined) as BgNotificationDetails | undefined;
	if (!content.includes("background-task-notification") && (!details || typeof details !== "object" || !details.task)) {
		return undefined;
	}
	return notificationComponent(details, content, options, theme);
}
