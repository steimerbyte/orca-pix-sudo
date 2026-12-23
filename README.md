# Pix Sudo (Orca plugin)

Shows the `sudo_run` approval from OMP in Orca's right sidebar whenever OMP runs
inside Orca. The panel shows the intent, the exact command, the requesting
process and cwd, and — when sudo has no cached ticket — a masked password field
with `Run as root` and `Deny`.

Orca has no plugin dialog API. The panel is the closest supported surface: the
worker opens it with `orca plugin open local.pix-sudo --panel sudo` and also
posts a desktop notification. `orca plugin open` never steals focus.

## How it works

```
OMP sudo_run ── Unix socket ──> trusted-worker ── panels.post ──> panel
       ^                                                        │
       └──────────── sudo.decide { id, action, password? } ─────┘
```

- Socket: `$XDG_RUNTIME_DIR/pix-sudo/agent.sock` (fallback
  `$TMPDIR/pix-sudo-<uid>/agent.sock`), directory `0700`, socket `0600`.
- One newline-delimited JSON request per connection. The connection stays open
  until the panel decides; a client disconnect drops its queued request.
- Requests are serialised: one active prompt, up to 8 pending. The active
  request auto-denies after 60 s without input.
- The password is only forwarded to OMP. OMP runs `sudo -S -v`, so the PAM
  ticket belongs to OMP's terminal, and the password is never stored here.

The same user account can bind the socket path. That is the trust boundary: the
panel shows the requesting pid and cwd so a request can be recognised.

## Develop

```sh
orca plugin validate .
orca plugin test .        # 21 tests: controller, socket, worker, panel
orca plugin check .       # renders src/panel.check.ts scenarios
orca plugin dev load .     # prints grants and a fingerprint; needs --approve
```

`orca plugin dev load .` refuses without `--approve <fingerprint>`. The
fingerprint binds to this folder; later edits reload automatically.

## Files

- `src/protocol.ts` — request/decision and panel event types.
- `src/controller.ts` — queue, deadline, password attempts, decisions.
- `src/server.ts` — private Unix socket, validation, one request per connection.
- `src/worker.ts` — socket lifecycle, panel handles, status bar, auto-open.
- `src/panel.tsx` — the UI.
- `src/paths.ts` — socket directory with owner and symlink checks.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) © 2026 steimerbyte · SPDX: `LicenseRef-MITNC-1.0`

Source-available, not OSI open source. MIT-style terms for everyone except Anthropic, PBC and its affiliates.
