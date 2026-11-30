/// <reference types="node" />
import { randomUUID } from "node:crypto";
import {
	MAX_COMMAND_CHARS,
	MAX_PASSWORD_ATTEMPTS,
	MAX_QUEUE,
	MAX_REASON_CHARS,
	REQUEST_TIMEOUT_MS,
	type SudoDecision,
	type SudoRequest,
} from "./protocol.ts";

export type ControllerEvent =
	| { type: "request"; request: SudoRequest; waiting: number }
	| { type: "settled"; id: string; outcome: SudoDecision["action"]; message?: string; waiting: number }
	| { type: "queue"; waiting: number };

export interface ControllerOptions {
	timeoutMs?: number;
	onEvent?: (event: ControllerEvent) => void;
	/** Tests inject a fake clock; production uses Node timers. */
	now?: () => number;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

export interface AddRequest {
	id?: string;
	command: string;
	reason?: string;
	needsPassword: boolean;
	attempt?: number;
	error?: string;
	cwd?: string;
	pid?: number;
}

interface Pending {
	request: SudoRequest;
	respond: (decision: SudoDecision) => void;
}

export interface DecisionResult {
	ok: boolean;
	reason?: "gone" | "busy";
	message?: string;
}

/**
 * Serialises root requests: one panel, one decision at a time. The password is
 * forwarded to the caller and dropped; validation stays in OMP, where the PAM
 * ticket belongs to the agent's terminal.
 */
export class SudoController {
	private readonly queue: Pending[] = [];
	private active: Pending | null = null;
	private timer: unknown;
	private readonly timeoutMs: number;
	private readonly now: () => number;
	private readonly setTimer: (fn: () => void, ms: number) => unknown;
	private readonly clearTimer: (handle: unknown) => void;
	private readonly onEvent: (event: ControllerEvent) => void;
	private readonly ids = new Set<string>();

	constructor(options: ControllerOptions = {}) {
		this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
		this.now = options.now ?? Date.now;
		this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
		this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
		this.onEvent = options.onEvent ?? (() => {});
	}

	add(input: AddRequest, respond: (decision: SudoDecision) => void): SudoRequest | null {
		const command = input.command?.trim() ?? "";
		if (!command || command.length > MAX_COMMAND_CHARS) return null;
		if (input.reason && input.reason.length > MAX_REASON_CHARS) return null;
		if (this.queue.length + (this.active ? 1 : 0) >= MAX_QUEUE) return null;

		const id = input.id?.trim() || randomUUID();
		if (this.ids.has(id)) return null;
		const attempt = Math.min(Math.max(input.attempt ?? 1, 1), MAX_PASSWORD_ATTEMPTS);
		const request: SudoRequest = {
			id,
			command,
			needsPassword: input.needsPassword,
			attempt,
			deadline: this.now() + this.timeoutMs,
			...(input.reason?.trim() ? { reason: input.reason.trim() } : {}),
			...(input.error?.trim() ? { error: input.error.trim() } : {}),
			...(input.cwd ? { cwd: input.cwd } : {}),
			...(typeof input.pid === "number" ? { pid: input.pid } : {}),
		};

		this.ids.add(id);
		const pending: Pending = { request, respond };
		this.queue.push(pending);
		if (!this.active) this.activateNext();
		else this.emit({ type: "queue", waiting: this.queue.length });
		return request;
	}

	state(): { request: SudoRequest | null; waiting: number } {
		return { request: this.active?.request ?? null, waiting: this.queue.length };
	}

	touch(id: string): boolean {
		if (!this.active || this.active.request.id !== id) return false;
		this.active.request.deadline = this.now() + this.timeoutMs;
		this.armTimer();
		return true;
	}

	decide(id: string, action: "allow" | "deny", password?: string): DecisionResult {
		if (!this.active || this.active.request.id !== id) return { ok: false, reason: "gone" };
		if (action === "deny") {
			this.settle({ action: "deny" }, "deny");
			return { ok: true };
		}
		if (this.active.request.needsPassword && !password) {
			return { ok: false, reason: "busy", message: "Password required." };
		}
		const decision: SudoDecision = password?.trim()
			? { action: "allow", password }
			: { action: "allow" };
		this.settle(decision, "allow");
		return { ok: true };
	}

	/** The OMP client went away; drop its request without answering it. */
	cancel(id: string): void {
		if (this.active?.request.id === id) {
			this.settle(undefined, "cancelled");
			return;
		}
		const index = this.queue.findIndex((pending) => pending.request.id === id);
		if (index === -1) return;
		const [pending] = this.queue.splice(index, 1);
		this.ids.delete(pending.request.id);
		this.emit({ type: "queue", waiting: this.queue.length });
	}

	dispose(): void {
		const pending = this.active;
		this.active = null;
		this.clearTimer(this.timer);
		this.timer = undefined;
		pending?.respond({ action: "error", message: "Orca pix-sudo worker stopped." });
		for (const queued of this.queue.splice(0)) {
			queued.respond({ action: "error", message: "Orca pix-sudo worker stopped." });
			this.ids.delete(queued.request.id);
		}
		this.emit({ type: "queue", waiting: 0 });
	}

	private activateNext(): void {
		const next = this.queue.shift();
		if (!next) {
			this.emit({ type: "queue", waiting: 0 });
			return;
		}
		this.active = next;
		this.armTimer();
		this.emit({ type: "request", request: next.request, waiting: this.queue.length });
	}

	private armTimer(): void {
		this.clearTimer(this.timer);
		this.timer = this.setTimer(() => {
			if (!this.active) return;
			this.settle({ action: "timeout", message: "Timed out waiting for approval." }, "timeout");
		}, this.timeoutMs);
	}

	private settle(decision: SudoDecision | undefined, outcome: SudoDecision["action"]): void {
		const current = this.active;
		if (!current) return;
		this.active = null;
		this.clearTimer(this.timer);
		this.timer = undefined;
		this.ids.delete(current.request.id);
		if (decision) current.respond(decision);
		this.emit({
			type: "settled",
			id: current.request.id,
			outcome,
			...(decision?.message ? { message: decision.message } : {}),
			waiting: this.queue.length,
		});
		this.activateNext();
	}

	private emit(event: ControllerEvent): void {
		this.onEvent(event);
	}
}
