/// <reference types="node" />
import { assert, test } from "orca/testing";
import { SudoController } from "./controller.ts";
import type { SudoDecision } from "./protocol.ts";

interface FakeClock {
	now: () => number;
	setTimer: (fn: () => void, ms: number) => unknown;
	clearTimer: (handle: unknown) => void;
	advance: (ms: number) => void;
}

function fakeClock(): FakeClock {
	let time = 0;
	let sequence = 0;
	const timers = new Map<number, { at: number; fn: () => void }>();
	return {
		now: () => time,
		setTimer(fn, ms) {
			const id = ++sequence;
			timers.set(id, { at: time + ms, fn });
			return id;
		},
		clearTimer(handle) {
			timers.delete(handle as number);
		},
		advance(ms) {
			time += ms;
			for (const [id, timer] of [...timers]) {
				if (timer.at > time) continue;
				timers.delete(id);
				timer.fn();
			}
		},
	};
}

function setup() {
	const clock = fakeClock();
	const decisions: SudoDecision[] = [];
	const events: string[] = [];
	const controller = new SudoController({
		now: clock.now,
		setTimer: clock.setTimer,
		clearTimer: clock.clearTimer,
		onEvent: (event) => events.push(event.type),
	});
	return { clock, decisions, events, controller };
}

test("allows a request without a password and clears the queue", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "systemctl restart nginx", needsPassword: false }, (decision) => decisions.push(decision));
	const request = controller.state().request;
	assert.ok(request);
	assert.equal(request.command, "systemctl restart nginx");
	assert.deepEqual(controller.decide(request.id, "allow"), { ok: true });
	assert.deepEqual(decisions, [{ action: "allow" }]);
	assert.equal(controller.state().request, null);
});

test("forwards the password only for an allow decision", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "id", needsPassword: true }, (decision) => decisions.push(decision));
	const request = controller.state().request;
	assert.ok(request);
	assert.deepEqual(controller.decide(request.id, "allow"), {
		ok: false,
		reason: "busy",
		message: "Password required.",
	});
	assert.deepEqual(controller.decide(request.id, "allow", "hunter2"), { ok: true });
	assert.deepEqual(decisions, [{ action: "allow", password: "hunter2" }]);
});

test("forwards a password with surrounding spaces unchanged", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "id", needsPassword: true }, (decision) => decisions.push(decision));
	const request = controller.state().request;
	assert.ok(request);
	assert.deepEqual(controller.decide(request.id, "allow", "  secret  "), { ok: true });
	assert.deepEqual(decisions, [{ action: "allow", password: "  secret  " }]);
});

test("denies and moves to the next queued request", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "first", needsPassword: false }, (decision) => decisions.push(decision));
	controller.add({ command: "second", needsPassword: false }, (decision) => decisions.push(decision));
	assert.equal(controller.state().request?.command, "first");
	assert.equal(controller.state().waiting, 1);

	const first = controller.state().request;
	assert.ok(first);
	assert.deepEqual(controller.decide(first.id, "deny"), { ok: true });
	assert.deepEqual(decisions, [{ action: "deny" }]);
	assert.equal(controller.state().request?.command, "second");
	assert.equal(controller.state().waiting, 0);
});

test("times out the active request and starts the next one", () => {
	const { clock, decisions, controller } = setup();
	controller.add({ command: "slow", needsPassword: false }, (decision) => decisions.push(decision));
	controller.add({ command: "next", needsPassword: false }, (decision) => decisions.push(decision));
	clock.advance(60_000);
	assert.deepEqual(decisions, [{ action: "timeout", message: "Timed out waiting for approval." }]);
	assert.equal(controller.state().request?.command, "next");
});

test("touch extends the deadline once", () => {
	const { clock, decisions, controller } = setup();
	controller.add({ command: "id", needsPassword: false }, (decision) => decisions.push(decision));
	const request = controller.state().request;
	assert.ok(request);
	clock.advance(30_000);
	assert.equal(controller.touch(request.id), true);
	clock.advance(30_000);
	assert.equal(controller.state().request?.id, request.id);
	assert.deepEqual(decisions, []);
	clock.advance(30_000);
	assert.deepEqual(decisions, [{ action: "timeout", message: "Timed out waiting for approval." }]);
});

test("cancelling the active request starts the next one without answering", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "first", needsPassword: false }, (decision) => decisions.push(decision));
	controller.add({ command: "second", needsPassword: false }, (decision) => decisions.push(decision));
	const first = controller.state().request;
	assert.ok(first);
	controller.cancel(first.id);
	assert.deepEqual(decisions, []);
	assert.equal(controller.state().request?.command, "second");
});

test("dispose answers the active and queued clients with an error", () => {
	const { decisions, controller } = setup();
	controller.add({ command: "first", needsPassword: false }, (decision) => decisions.push(decision));
	controller.add({ command: "second", needsPassword: false }, (decision) => decisions.push(decision));
	controller.dispose();
	assert.deepEqual(decisions, [
		{ action: "error", message: "Orca pix-sudo worker stopped." },
		{ action: "error", message: "Orca pix-sudo worker stopped." },
	]);
	assert.deepEqual(controller.state(), { request: null, waiting: 0 });
});

test("rejects empty, oversized and duplicate requests", () => {
	const { controller } = setup();
	assert.equal(controller.add({ command: "  ", needsPassword: false }, () => {}), null);
	assert.equal(controller.add({ command: "x".repeat(9000), needsPassword: false }, () => {}), null);
	const request = controller.add({ id: "fixed", command: "id", needsPassword: false }, () => {});
	assert.ok(request);
	assert.equal(controller.add({ id: "fixed", command: "id", needsPassword: false }, () => {}), null);
});
