/// <reference types="node" />
import { chmodSync, existsSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { connect, createServer, type Server, type Socket } from "node:net";
import { ensurePrivateDir } from "./paths.ts";
import {
	MAX_COMMAND_CHARS,
	MAX_REASON_CHARS,
	PROTOCOL_VERSION,
	type SocketRequest,
	type SudoDecision,
} from "./protocol.ts";

const MAX_FRAME_BYTES = 64 * 1024;
const CONNECT_PROBE_MS = 300;

export interface SudoServerOptions {
	socketPath: string;
	onRequest: (request: SocketRequest, respond: (decision: SudoDecision) => void) => void;
	/** The client closed the connection before a decision; drop its request. */
	onCancel?: (id: string) => void;
	log?: (message: string) => void;
}

export interface SudoServer {
	readonly path: string;
	close(): Promise<void>;
}

function canConnect(path: string): Promise<boolean> {
	const { promise, resolve } = Promise.withResolvers<boolean>();
	const socket = connect(path);
	const timer = setTimeout(() => {
		socket.destroy();
		resolve(false);
	}, CONNECT_PROBE_MS);
	socket.once("connect", () => {
		clearTimeout(timer);
		socket.destroy();
		resolve(true);
	});
	socket.once("error", () => {
		clearTimeout(timer);
		resolve(false);
	});
	return promise;
}

type ParseResult = { ok: true; request: SocketRequest } | { ok: false; error: string };

function parseRequest(line: string): ParseResult {
	let value: unknown;
	try {
		value = JSON.parse(line);
	} catch {
		return { ok: false, error: "invalid JSON" };
	}
	if (typeof value !== "object" || value === null) return { ok: false, error: "not an object" };
	const request = value as Partial<SocketRequest>;
	if (request.v !== PROTOCOL_VERSION || request.type !== "request") return { ok: false, error: "unsupported protocol" };
	if (typeof request.id !== "string" || request.id.length === 0 || request.id.length > 128) {
		return { ok: false, error: "invalid id" };
	}
	if (typeof request.command !== "string" || request.command.trim().length === 0) {
		return { ok: false, error: "missing command" };
	}
	if (request.command.length > MAX_COMMAND_CHARS) return { ok: false, error: "command too long" };
	if (typeof request.needsPassword !== "boolean") return { ok: false, error: "invalid needsPassword" };
	if (request.reason !== undefined && (typeof request.reason !== "string" || request.reason.length > MAX_REASON_CHARS)) {
		return { ok: false, error: "invalid reason" };
	}
	if (request.error !== undefined && (typeof request.error !== "string" || request.error.length > 500)) {
		return { ok: false, error: "invalid error" };
	}
	if (request.cwd !== undefined && (typeof request.cwd !== "string" || request.cwd.length > 4096)) {
		return { ok: false, error: "invalid cwd" };
	}
	if (request.pid !== undefined && (!Number.isInteger(request.pid) || request.pid <= 0)) {
		return { ok: false, error: "invalid pid" };
	}
	return { ok: true, request: request as SocketRequest };
}

/**
 * Listens on a user-private Unix socket. One request per connection; the
 * connection stays open until the panel decides or OMP goes away.
 */
export async function startSudoServer(options: SudoServerOptions): Promise<SudoServer> {
	const path = options.socketPath;
	const dir = ensurePrivateDir(dirname(path));
	if (existsSync(path)) {
		if (await canConnect(path)) throw new Error(`another pix-sudo worker is listening on ${path}`);
		unlinkSync(path);
	}

	const sockets = new Set<Socket>();
	const server: Server = createServer((socket) => {
		sockets.add(socket);
		socket.setEncoding("utf8");
		let buffer = "";
		let settled = false;
		let requestId: string | null = null;

		const respond = (decision: SudoDecision, id: string) => {
			if (settled || socket.destroyed) return;
			settled = true;
			const frame = { v: PROTOCOL_VERSION, type: "decision", id, ...decision };
			socket.end(`${JSON.stringify(frame)}\n`);
		};

		socket.on("error", (error) => {
			options.log?.(`socket error: ${error.message}`);
			sockets.delete(socket);
		});
		socket.on("close", () => {
			sockets.delete(socket);
			if (!settled && requestId) options.onCancel?.(requestId);
			settled = true;
		});
		socket.on("data", (chunk: string) => {
			if (settled) return;
			buffer += chunk;
			if (buffer.length > MAX_FRAME_BYTES) {
				respond({ action: "error", message: "request too large" }, "");
				return;
			}
			const newline = buffer.indexOf("\n");
			if (newline === -1) return;
			const line = buffer.slice(0, newline).trim();
			buffer = buffer.slice(newline + 1);
			const parsed = parseRequest(line);
			if (!parsed.ok) {
				respond({ action: "error", message: parsed.error }, "");
				return;
			}
			requestId = parsed.request.id;
			options.onRequest(parsed.request, (decision) => respond(decision, parsed.request.id));
		});
	});

	const listening = Promise.withResolvers<void>();
	server.once("error", listening.reject);
	server.listen(path, () => {
		server.off("error", listening.reject);
		listening.resolve();
	});
	await listening.promise;
	chmodSync(path, 0o600);
	options.log?.(`listening on ${path} (dir ${dir})`);

	return {
		path,
		async close() {
			for (const socket of sockets) socket.destroy();
			sockets.clear();
			const closed = Promise.withResolvers<void>();
			server.close(() => closed.resolve());
			await closed.promise;
			if (existsSync(path)) unlinkSync(path);
		},
	};
}
