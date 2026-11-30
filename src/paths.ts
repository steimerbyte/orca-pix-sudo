/// <reference types="node" />
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DIR_NAME = "pix-sudo";
const SOCKET_NAME = "agent.sock";

/**
 * The private directory both sides agree on. XDG_RUNTIME_DIR is already
 * per-user and 0700; the /tmp fallback adds the uid because /tmp is shared.
 */
export function socketDir(): string {
	const runtime = process.env.XDG_RUNTIME_DIR?.trim();
	if (runtime) return join(runtime, DIR_NAME);
	if (process.platform === "win32") return join(tmpdir(), `${DIR_NAME}-${process.env.USERNAME ?? "user"}`);
	const uid = typeof process.getuid === "function" ? process.getuid() : 0;
	return join(tmpdir(), `${DIR_NAME}-${uid}`);
}

export function socketPath(): string {
	return join(socketDir(), SOCKET_NAME);
}

/**
 * Create the socket directory as 0700 and refuse to use one that another user
 * owns or that is a symlink. A same-user process can still reach the socket;
 * that is the trust boundary, so the panel shows who asked.
 */
export function ensurePrivateDir(dir = socketDir()): string {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const stat = lstatSync(dir);
	if (!stat.isDirectory()) throw new Error(`${dir} is not a directory`);
	if (stat.isSymbolicLink()) throw new Error(`${dir} is a symlink`);
	if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
		throw new Error(`${dir} is owned by uid ${stat.uid}, not ${process.getuid()}`);
	}
	chmodSync(dir, 0o700);
	return dir;
}
