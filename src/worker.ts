/// <reference types="node" />
import { execFile } from "node:child_process";
import { join } from "node:path";
import type { OrcaWorkerApi } from "orca/worker";
import { SudoController } from "./controller.ts";
import { socketPath } from "./paths.ts";
import { startSudoServer, type SudoServer } from "./server.ts";
import type { SocketRequest, SudoDecision } from "./protocol.ts";

const STATUS_ID = "sudo";
const PANEL_ID = "sudo";
const PLUGIN_KEY = "local.pix-sudo";

interface Runtime {
	controller: SudoController | null;
	server: SudoServer | null;
	listening: boolean;
	detail: string;
}

const runtime: Runtime = { controller: null, server: null, listening: false, detail: "" };

/** The CLI talks to the running Orca host; a worker has no host call that opens its own panel. */
function openPanel(orca: OrcaWorkerApi): void {
	if (process.env.ORCA_PLUGIN_TEST_ROOT || process.env.PIX_SUDO_NO_OPEN === "1") return;
	// The worker inherits no CLI path; /usr/bin/orca is the GNOME screen reader,
	// so resolve the IDE shim from the user data dir before falling back.
	const cli =
		process.env.ORCA_CLI_COMMAND?.trim() ||
		(process.env.ORCA_CLI_BIN_DIR ? join(process.env.ORCA_CLI_BIN_DIR, "orca") : "") ||
		(process.env.ORCA_USER_DATA_PATH ? join(process.env.ORCA_USER_DATA_PATH, "linux-orca-cli-shim", "orca") : "") ||
		"orca";
	execFile(
		cli,
		["plugin", "open", PLUGIN_KEY, "--panel", PANEL_ID, "--json"],
		{ timeout: 5_000 },
		(error, _stdout, stderr) => {
			if (error) orca.log(`pix-sudo: could not open panel: ${error.message}${stderr ? `: ${stderr.trim().slice(0, 200)}` : ""}`);
		},
	);
}

async function updateStatus(orca: OrcaWorkerApi): Promise<void> {
	const waiting = runtime.controller?.state().waiting ?? 0;
	const active = runtime.controller?.state().request;
	const count = waiting + (active ? 1 : 0);
	const text = count > 0 ? `Sudo: ${count}` : runtime.listening ? "Sudo ready" : "Sudo off";
	const tone = count > 0 ? "warning" : runtime.listening ? "neutral" : "danger";
	try {
		await orca.host.call("statusBar.update", {
			id: STATUS_ID,
			text,
			tone,
			tooltip: runtime.detail || "pix-sudo bridge",
		});
	} catch (error) {
		orca.log(`pix-sudo: status bar update failed: ${(error as Error).message}`);
	}
}

function notify(orca: OrcaWorkerApi, request: { command: string }, attempt: number): void {
	if (attempt > 1) return;
	void orca.host
		.call("notifications.show", {
			title: "Sudo approval needed",
			body: request.command.slice(0, 180),
		})
		.catch((error: Error) => orca.log(`pix-sudo: notification failed: ${error.message}`));
}

export async function deactivate(): Promise<void> {
	runtime.controller?.dispose();
	runtime.controller = null;
	await runtime.server?.close().catch(() => {});
	runtime.server = null;
	runtime.listening = false;
	runtime.detail = "";
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
	await deactivate();

	const controller = new SudoController({
		onEvent: (event) => {
			if (event.type === "request") {
				orca.panels.post("sudo.request", event.request);
				notify(orca, event.request, event.request.attempt);
				openPanel(orca);
			} else if (event.type === "settled") {
				orca.panels.post("sudo.settled", {
					id: event.id,
					outcome: event.outcome,
					...(event.message ? { message: event.message } : {}),
				});
			} else {
				orca.panels.post("sudo.queue", { waiting: event.waiting });
			}
			void updateStatus(orca);
		},
	});
	runtime.controller = controller;

	orca.panels.handle("sudo.state", () => ({
		...controller.state(),
		listening: runtime.listening,
		...(runtime.detail ? { detail: runtime.detail } : {}),
	}));
	orca.panels.handle("sudo.decide", ({ id, action, password }) => controller.decide(id, action, password));
	orca.panels.handle("sudo.touch", ({ id }) => ({ ok: controller.touch(id) }));
	orca.commands.register("sudo.open", () => {
		openPanel(orca);
		return "Opening Pix Sudo";
	});

	const path = socketPath();
	if (process.env.ORCA_PLUGIN_TEST_ROOT || process.env.PIX_SUDO_DISABLE_SOCKET === "1") {
		runtime.detail = "Worker socket disabled.";
	} else {
		try {
			runtime.server = await startSudoServer({
				socketPath: path,
				onRequest: (request: SocketRequest, respond: (decision: SudoDecision) => void) => {
					const added = controller.add(request, respond);
					if (!added) respond({ action: "error", message: "Request rejected: queue full or invalid." });
				},
				onCancel: (id) => controller.cancel(id),
				log: (message) => orca.log(`pix-sudo: ${message}`),
			});
			runtime.listening = true;
			runtime.detail = `Listening on ${path}`;
		} catch (error) {
			runtime.listening = false;
			runtime.detail = `Socket failed: ${(error as Error).message}`;
			orca.log(`pix-sudo: ${runtime.detail}`);
		}
	}

	orca.panels.post("sudo.status", {
		listening: runtime.listening,
		...(runtime.detail ? { detail: runtime.detail } : {}),
	});
	await updateStatus(orca);
}
