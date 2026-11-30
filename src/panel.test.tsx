import { assert, mockHost, mount, test } from "orca/testing";
import * as panel from "./panel";
import type { SudoRequest } from "./protocol.ts";

const base: SudoRequest = {
	id: "req-1",
	command: "systemctl restart nginx",
	reason: "Restart the web server.",
	needsPassword: false,
	attempt: 1,
	deadline: Date.now() + 60_000,
	pid: 4242,
	cwd: "/home/steimer/workspace/example",
};

function hostFor(request: SudoRequest | null, decided: Array<Record<string, unknown>>) {
	return mockHost({
		requests: {
			"sudo.state": { request, waiting: 0, listening: true, detail: "Listening on /tmp/agent.sock" },
			"sudo.decide": (input) => {
				decided.push(input as Record<string, unknown>);
				return { ok: true };
			},
			"sudo.touch": () => ({ ok: true }),
		},
	});
}

test("shows a request and sends an allow without a password", async () => {
	const decided: Array<Record<string, unknown>> = [];
	const view = await mount(panel, { host: hostFor(base, decided) });
	await view.post("sudo.request", base);
	assert.ok(view.find({ text: /systemctl restart nginx/ }));
	assert.ok(view.find({ label: /Restart the web server/ }));

	await view.press({ text: "Allow" });
	assert.deepEqual(decided, [{ id: "req-1", action: "allow" }]);
	assert.ok(view.find({ text: /Approved/ }));
	assert.deepEqual(view.errors, []);
	assert.deepEqual(view.refusals, []);
	await view.unmount();
});

test("asks for the password only when the ticket is missing", async () => {
	const decided: Array<Record<string, unknown>> = [];
	const view = await mount(panel, { host: hostFor({ ...base, needsPassword: true }, decided) });
	await view.post("sudo.request", { ...base, needsPassword: true });

	assert.ok(view.find({ label: "Sudo password" }));
	await view.type({ label: "Sudo password" }, "hunter2");
	await view.press({ text: "Run as root" });

	assert.deepEqual(decided, [{ id: "req-1", action: "allow", password: "hunter2" }]);
	assert.ok(view.find({ text: /Password sent/ }));
	assert.deepEqual(view.errors, []);
	await view.unmount();
});

test("denies without asking for a password", async () => {
	const decided: Array<Record<string, unknown>> = [];
	const view = await mount(panel, { host: hostFor(base, decided) });
	await view.post("sudo.request", base);
	await view.press({ text: "Deny" });
	assert.deepEqual(decided, [{ id: "req-1", action: "deny" }]);
	assert.ok(view.find({ text: /Denied/ }));
	await view.unmount();
});

test("shows the error from a previous wrong password", async () => {
	const view = await mount(panel, { host: hostFor({ ...base, attempt: 2, error: "Wrong password. 2 attempts left." }, []) });
	assert.ok(view.find({ text: /Wrong password/ }));
	await view.unmount();
});
