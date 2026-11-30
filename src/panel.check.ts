import { defineCheck } from "orca/testing";
import type { SudoRequest } from "./protocol.ts";

const base: SudoRequest = {
	id: "check-1",
	command: "systemctl restart nginx",
	reason: "Restart the web server after a config change.",
	needsPassword: false,
	attempt: 1,
	deadline: Date.now() + 60_000,
	pid: 4242,
	cwd: "/home/steimer/workspace/example",
};

const state = (request: SudoRequest | null) => ({
	requests: {
		"sudo.state": { request, waiting: 0, listening: true, detail: "Listening on /run/user/1000/pix-sudo/agent.sock" },
	},
});

export default defineCheck({
	idle: state(null),
	confirm: state(base),
	password: state({ ...base, needsPassword: true }),
	retry: state({ ...base, attempt: 2, error: "Wrong password. 2 attempts left." }),
	retryPassword: state({
		...base,
		needsPassword: true,
		attempt: 2,
		error: "Wrong password. 2 attempts left.",
	}),
});
