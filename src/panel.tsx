// No build step: Orca compiles this TSX when it loads. All state lives in atoms;
// components panels have no hooks and no DOM.
import {
	atom,
	Badge,
	Button,
	Callout,
	Code,
	EmptyState,
	Heading,
	Input,
	plugin,
	read,
	Row,
	set,
	Spinner,
	Stack,
	Text,
	type PanelContext,
} from "orca";
import type { SudoRequest } from "./protocol.ts";

interface ViewState {
	request: SudoRequest | null;
	waiting: number;
	listening: boolean;
	detail: string;
	phase: "idle" | "review" | "password" | "sending" | "done";
	password: string;
	error: string;
	notice: string;
}

const initial: ViewState = {
	request: null,
	waiting: 0,
	listening: false,
	detail: "",
	phase: "idle",
	password: "",
	error: "",
	notice: "",
};

const view = atom<ViewState>(initial);

interface SudoStateView {
	request: SudoRequest | null;
	waiting: number;
	listening: boolean;
	detail?: string;
}

function applyState(state: SudoStateView): void {
	const current = read(view);
	if (
		state.request &&
		current.request?.id === state.request.id &&
		(current.phase === "password" || current.phase === "sending" || current.phase === "done")
	) {
		setView({
			...current,
			waiting: state.waiting,
			listening: state.listening,
			detail: state.detail ?? "",
		});
		return;
	}
	setView({
		...current,
		request: state.request,
		waiting: state.waiting,
		listening: state.listening,
		detail: state.detail ?? "",
		phase: state.request ? (state.request.needsPassword ? "password" : "review") : "idle",
		password: "",
		error: "",
		notice: "",
	});
}

function setView(next: ViewState): void {
	set(view, next);
}

export function setup(ctx: PanelContext): void {
	ctx.subscriptions.push(
		plugin.on("sudo.request", (request) => {
			const current = read(view);
			setView({
				...current,
				request,
				phase: request.needsPassword ? "password" : "review",
				password: "",
				error: "",
				notice: "",
			});
		}),
		plugin.on("sudo.settled", ({ id, outcome, message }) => {
			const current = read(view);
			if (!current.request || current.request.id !== id) return;
			setView({
				...current,
				phase: "done",
				password: "",
				notice:
					outcome === "allow"
						? current.request.needsPassword
							? "Password sent. OMP validates it and runs the command if it is correct."
							: "Approved. OMP runs the command."
						: outcome === "deny"
							? "Denied."
							: outcome === "timeout"
								? "Timed out; the request was denied."
								: message || "The request ended.",
			});
		}),
		plugin.on("sudo.status", ({ listening, detail }) =>
			setView({ ...read(view), listening, detail: detail ?? "" }),
		),
		plugin.on("sudo.queue", ({ waiting }) => setView({ ...read(view), waiting })),
	);

	void plugin
		.request("sudo.state")
		.then(applyState)
		.catch((error: Error) => setView({ ...read(view), error: error.message, phase: "idle" }));
}

async function decide(action: "allow" | "deny"): Promise<void> {
	const current = read(view);
	const request = current.request;
	if (!request) return;
	const password = action === "allow" && request.needsPassword ? current.password : undefined;
	setView({ ...current, phase: "sending", error: "" });
	try {
		const answer = await plugin.request("sudo.decide", {
			id: request.id,
			action,
			...(password ? { password } : {}),
		});
		const latest = read(view);
		if (latest.request?.id !== request.id) return;
		if (answer.ok) {
			setView({
				...latest,
				phase: "done",
				password: "",
				notice:
					action === "allow"
						? request.needsPassword
							? "Password sent. OMP validates it and runs the command if it is correct."
							: "Approved. OMP runs the command."
						: "Denied.",
			});
			return;
		}
		setView({
			...latest,
			phase: answer.reason === "gone" ? "done" : "password",
			password: "",
			error: answer.message ?? (answer.reason === "gone" ? "This request expired." : "Could not send the decision."),
		});
	} catch (error) {
		setView({ ...read(view), phase: request.needsPassword ? "password" : "review", error: (error as Error).message });
	}
}

function dismiss(): void {
	void plugin
		.request("sudo.state")
		.then(applyState)
		.catch((error: Error) => setView({ ...read(view), phase: "idle", error: error.message }));
}

export default function Panel() {
	const state = read(view);
	const request = state.request;

	return (
		<Stack gap="md">
			<Row justify="between">
				<Heading>Pix Sudo</Heading>
				<Badge tone={request ? "danger" : state.listening ? "neutral" : "warning"}>
					{request ? "approval" : state.listening ? "ready" : "off"}
				</Badge>
			</Row>

			{!request ? (
				<EmptyState
					title="No sudo request"
					description="When pix_sudo in OMP needs root, its approval appears here automatically."
					icon="terminal"
				/>
			) : (
				<Stack gap="sm">
					<Text muted size="xs">
						Requested by OMP{request.pid ? ` (pid ${request.pid})` : ""}
						{request.cwd ? ` in ${request.cwd}` : ""}
					</Text>
					<Callout tone="warning" title={request.reason || "No reason given"}>
						<Code block>{request.command}</Code>
					</Callout>

					{request.error ? (
						<Callout tone="danger" title="Previous attempt">
							{request.error}
						</Callout>
					) : null}

					{state.phase === "review" ? (
						<Stack gap="sm">
							<Text muted size="xs">
								A sudo ticket is cached; no password is needed.
							</Text>
							<Text muted size="xs">
								Auto-denies after 60 s without input.
							</Text>
							<Row gap="xs">
								<Button tone="danger" onPress={() => void decide("allow")}>
									Allow
								</Button>
								<Button variant="outline" onPress={() => void decide("deny")}>
									Deny
								</Button>
							</Row>
						</Stack>
					) : null}

					{state.phase === "password" ? (
						<Stack gap="sm">
							<Text muted size="xs">
								sudo has no cached ticket. Enter the password to refresh it.
							</Text>
							<Input
								label="Sudo password"
								type="password"
								value={state.password}
								onChange={(password) => setView({ ...read(view), password, error: "" })}
								onSubmit={() => {
									if (read(view).password.length > 0) void decide("allow");
								}}
							/>
							<Text muted size="xs">
								Attempt {request.attempt} of 3. OMP validates the password and refreshes sudo's ticket;
								the password is not stored.
							</Text>
							<Row gap="xs">
								<Button
									tone="danger"
									disabled={state.password.length === 0}
									onPress={() => void decide("allow")}
								>
									Run as root
								</Button>
								<Button variant="outline" onPress={() => void decide("deny")}>
									Deny
								</Button>
							</Row>
						</Stack>
					) : null}

					{state.phase === "sending" ? <Spinner label="Sending decision" /> : null}

					{state.phase === "done" ? (
						<Stack gap="sm">
							<Callout tone={state.notice.startsWith("Approved") ? "success" : "neutral"} title="Decision sent">
								{state.notice}
							</Callout>
							<Button variant="ghost" onPress={dismiss}>
								Done
							</Button>
						</Stack>
					) : null}

					{state.waiting > 0 ? (
						<Text muted size="xs">
							{state.waiting} more request{state.waiting === 1 ? "" : "s"} waiting.
						</Text>
					) : null}
				</Stack>
			)}

			{state.error ? <Text tone="danger" size="xs">{state.error}</Text> : null}
			{state.detail ? (
				<Text muted size="xs">
					{state.detail}
				</Text>
			) : null}
		</Stack>
	);
}
