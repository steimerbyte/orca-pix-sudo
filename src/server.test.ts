/// <reference types="node" />
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assert, test } from "orca/testing";
import { startSudoServer } from "./server.ts";
import type { SocketRequest } from "./protocol.ts";

function readLine(socket: Socket): Promise<string> {
	const { promise, resolve, reject } = Promise.withResolvers<string>();
	let buffer = "";
	socket.setEncoding("utf8");
	socket.on("data", (chunk: string) => {
		buffer += chunk;
		const newline = buffer.indexOf("\n");
		if (newline !== -1) resolve(buffer.slice(0, newline));
	});
	socket.once("error", reject);
	return promise;
}

function tempSocket(): { dir: string; path: string } {
	const dir = mkdtempSync(join(tmpdir(), "pix-sudo-test-"));
	return { dir, path: join(dir, "agent.sock") };
}

test("accepts a request and returns the panel's decision", async () => {
	const { dir, path } = tempSocket();
	let seen: SocketRequest | null = null;
	const server = await startSudoServer({
		socketPath: path,
		onRequest(request, respond) {
			seen = request;
			respond({ action: "allow", password: "hunter2" });
		},
	});
	const client = connect(path);
	await new Promise<void>((resolve, reject) => {
		client.once("connect", resolve);
		client.once("error", reject);
	});
	client.write(
		`${JSON.stringify({
			v: 1,
			type: "request",
			id: "req-1",
			command: "id",
			needsPassword: true,
			attempt: 1,
			pid: 1234,
			cwd: "/tmp",
		})}\n`,
	);
	const line = await readLine(client);
	const decision = JSON.parse(line) as { type: string; id: string; action: string; password?: string };
	assert.equal(decision.type, "decision");
	assert.equal(decision.id, "req-1");
	assert.equal(decision.action, "allow");
	assert.equal(decision.password, "hunter2");
	assert.ok(seen);
	assert.equal((seen as SocketRequest).command, "id");
	client.destroy();
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

test("accepts a retry frame that carries an error field", async () => {
	const { dir, path } = tempSocket();
	let seen: SocketRequest | null = null;
	const server = await startSudoServer({
		socketPath: path,
		onRequest(request, respond) {
			seen = request;
			respond({ action: "allow", password: "hunter2" });
		},
	});
	const client = connect(path);
	await new Promise<void>((resolve, reject) => {
		client.once("connect", resolve);
		client.once("error", reject);
	});
	client.write(
		`${JSON.stringify({
			v: 1,
			type: "request",
			id: "req-retry",
			command: "id",
			needsPassword: true,
			attempt: 2,
			error: "Wrong password. 2 attempts left.",
		})}\n`,
	);
	const decision = JSON.parse(await readLine(client)) as { id: string; action: string };
	assert.equal(decision.id, "req-retry");
	assert.equal(decision.action, "allow");
	assert.equal((seen as SocketRequest | null)?.error, "Wrong password. 2 attempts left.");
	client.destroy();
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

test("answers malformed JSON with an error instead of crashing", async () => {
	const { dir, path } = tempSocket();
	const server = await startSudoServer({ socketPath: path, onRequest: () => {} });
	const client = connect(path);
	await new Promise<void>((resolve, reject) => {
		client.once("connect", resolve);
		client.once("error", reject);
	});
	client.write("{not json\n");
	const decision = JSON.parse(await readLine(client)) as { action: string; message: string };
	assert.equal(decision.action, "error");
	assert.match(decision.message, /invalid JSON/);
	client.destroy();
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

test("replaces a stale socket file", async () => {
	const { dir, path } = tempSocket();
	writeFileSync(path, "");
	const server = await startSudoServer({ socketPath: path, onRequest: () => {} });
	assert.equal(server.path, path);
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

test("refuses a second worker on the same socket", async () => {
	const { dir, path } = tempSocket();
	const first = await startSudoServer({ socketPath: path, onRequest: () => {} });
	await assert.rejects(startSudoServer({ socketPath: path, onRequest: () => {} }), /another pix-sudo worker/);
	await first.close();
	rmSync(dir, { recursive: true, force: true });
});

test("tells the controller when the client disappears", async () => {
	const { dir, path } = tempSocket();
	const cancelled = Promise.withResolvers<string>();
	const received = Promise.withResolvers<void>();
	const server = await startSudoServer({
		socketPath: path,
		onRequest: () => received.resolve(),
		onCancel: (id) => cancelled.resolve(id),
	});
	const client = connect(path);
	await new Promise<void>((resolve, reject) => {
		client.once("connect", resolve);
		client.once("error", reject);
	});
	client.write(
		`${JSON.stringify({ v: 1, type: "request", id: "req-2", command: "id", needsPassword: false })}\n`,
	);
	await received.promise;
	client.destroy();
	assert.equal(await cancelled.promise, "req-2");
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

test("keeps the socket private", async () => {
	const { dir, path } = tempSocket();
	const server = await startSudoServer({ socketPath: path, onRequest: () => {} });
	assert.equal(statSync(path).mode & 0o777, 0o600);
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

