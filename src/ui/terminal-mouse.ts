/**
 * Raw mouse parsing for regular (main-screen) mode.
 *
 * pi 1.12: TuiMainScreen parses no mouse sequences at all (only the fullscreen
 * TuiAltScreen does, natively), so the dock keeps its own parser for wheel
 * events. Input arrives already split by pi-tui's StdinBuffer — one complete
 * sequence per `handleTerminalInput` call — so single-sequence matching is
 * enough; `parseMouseInput` still tolerates multi-sequence chunks.
 *
 * Mouse reporting itself is left to the TUI: in fullscreen mode TuiAltScreen
 * enables/disables it and dispatches normalized TuiMouseEvent to the widget's
 * handleMouse; regular mode has no mouse support (see PI-1.12-MIGRATION-ANALYSIS
 * §7 F3). Only the dispose-side disable is written here, to release reporting
 * the extension may have observed but never enabled itself.
 */

const SGR_MOUSE_RE = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;

export interface ParsedMousePoint {
	/** Zero-based column. */
	x: number;
	/** Zero-based row. */
	y: number;
	/** Raw SGR button encoding (bit 32 = motion, bit 64 = wheel). */
	button: number;
}

export interface ParsedMouseInput {
	/**
	 * Logical lines scrolled: negative scrolls up, positive scrolls down.
	 */
	wheelDelta: number;
	sawMouse: boolean;
	clickRow?: number;
	/** SGR primary-button press (zero-based coordinates). */
	press?: ParsedMousePoint;
	/** SGR motion while a button is held (mode 1002 button-event tracking). */
	motion?: ParsedMousePoint;
	/** SGR button release (zero-based coordinates). */
	release?: ParsedMousePoint;
}

export function parseMouseInput(data: string): ParsedMouseInput {
	let wheelDelta = 0;
	let sawMouse = false;
	let clickRow: number | undefined;
	let press: ParsedMousePoint | undefined;
	let motion: ParsedMousePoint | undefined;
	let release: ParsedMousePoint | undefined;

	// SGR format: \x1b[<Cb;Cx;Cy(M|m)
	if (data.includes("\x1b[<")) {
		SGR_MOUSE_RE.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = SGR_MOUSE_RE.exec(data)) !== null) {
			sawMouse = true;
			const button = Number(match[1]);
			const x = Number(match[2]) - 1;
			const y = Number(match[3]) - 1;
			const isRelease = match[4] === "m";
			const point: ParsedMousePoint = { x, y, button };

			if ((button & 64) !== 0) {
				// Wheel event
				const direction = button & 3;
				if (direction === 0) wheelDelta -= 1; // wheel up
				else if (direction === 1) wheelDelta += 1; // wheel down
			} else if (isRelease) {
				release = point;
			} else if ((button & 32) !== 0) {
				// Motion while a button is held (mode 1002)
				motion = point;
			} else if ((button & 3) === 0) {
				// Primary button press
				press = point;
				clickRow = Number(match[3]); // raw 1-based terminal row
			}
		}
	}

	// Normal / X10 format: \x1b[M` (up) and \x1b[Ma (down)
	if (data.includes("\x1b[M")) {
		sawMouse = true;
		for (let i = 0; i < data.length - 2; i++) {
			if (data[i] === "\x1b" && data[i + 1] === "[" && data[i + 2] === "M") {
				const btn = data.charCodeAt(i + 3);
				if (btn === 96) wheelDelta -= 1;
				else if (btn === 97) wheelDelta += 1;
			}
		}
	}

	return { wheelDelta, sawMouse, clickRow, press, motion, release };
}

export interface WritableTerminalHost {
	terminal?: {
		write?(data: string): void;
	};
}

export function disableTerminalMouse(host?: WritableTerminalHost): void {
	try {
		if (typeof host?.terminal?.write === "function") {
			host.terminal.write("\x1b[?1006l\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l");
		}
	} catch {}
}
