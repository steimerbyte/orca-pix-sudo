/// <reference types="node" />
import { assert, mountWorker, test } from "orca/testing";
import * as main from "./worker";

test("starts without a socket in the test runner and answers panel requests", async () => {
	const worker = await mountWorker(main);
	assert.deepEqual(await worker.request("sudo.state"), {
		request: null,
		waiting: 0,
		listening: false,
		detail: "Worker socket disabled.",
	});
	assert.deepEqual(await worker.request("sudo.decide", { id: "missing", action: "deny" }), {
		ok: false,
		reason: "gone",
	});
	assert.deepEqual(await worker.request("sudo.touch", { id: "missing" }), { ok: false });
	assert.deepEqual(worker.refusals, []);
	assert.equal(await worker.command("sudo.open"), "Opening Pix Sudo");
	await worker.deactivate();
});
