// The one contract shared by the Orca worker, its panel and the OMP-side client.
// Keep this file and omp-pix-sudo/src/orca-bridge.ts in step: both sides parse
// the same newline-delimited JSON on the Unix socket.

export const PROTOCOL_VERSION = 1;
export const MAX_COMMAND_CHARS = 8192;
export const MAX_REASON_CHARS = 2000;
export const MAX_QUEUE = 8;
export const REQUEST_TIMEOUT_MS = 60_000;
export const MAX_PASSWORD_ATTEMPTS = 3;

/** What the panel draws and what OMP asked for. No password is ever part of it. */
export interface SudoRequest {
	id: string;
	command: string;
	reason?: string;
	/** True when OMP has no cached PAM ticket and needs the password stage. */
	needsPassword: boolean;
	/** 1..MAX_PASSWORD_ATTEMPTS; a retry carries the previous failure in `error`. */
	attempt: number;
	/** Set on a retry after a rejected password. */
	error?: string;
	cwd?: string;
	pid?: number;
	/** Epoch ms; the worker auto-denies at this point without input. */
	deadline: number;
}

export type SudoAction = "allow" | "deny" | "timeout" | "error" | "cancelled";

export interface SudoDecision {
	action: SudoAction;
	/** Only for `allow` when OMP asked for a password. */
	password?: string;
	message?: string;
}

export interface SocketRequest {
	v: typeof PROTOCOL_VERSION;
	type: "request";
	id: string;
	command: string;
	reason?: string;
	needsPassword: boolean;
	attempt?: number;
	error?: string;
	cwd?: string;
	pid?: number;
}

export interface SocketDecision {
	v: typeof PROTOCOL_VERSION;
	type: "decision";
	id: string;
	action: SudoAction;
	password?: string;
	message?: string;
}

declare module "orca" {
	interface PluginRequests {
		"sudo.state": {
			output: {
				request: SudoRequest | null;
				waiting: number;
				listening: boolean;
				detail?: string;
			};
		};
		"sudo.decide": {
			input: { id: string; action: "allow" | "deny"; password?: string };
			output: { ok: boolean; reason?: "gone" | "busy"; message?: string };
		};
		"sudo.touch": {
			input: { id: string };
			output: { ok: boolean };
		};
	}

	interface PluginPanelEvents {
		"sudo.status": { listening: boolean; detail?: string };
		"sudo.request": SudoRequest;
		"sudo.settled": {
			id: string;
			outcome: SudoAction;
			message?: string;
		};
		"sudo.queue": { waiting: number };
	}
}
