# pi-mxc

A pi extension that sandboxes shell execution with Microsoft MXC and keeps file writes inside authorized paths.

`pi-mxc` is aimed at preventing accidental or destructive writes by an agent, not at enforcing a privilege-escalation boundary. Reads are unrestricted, network access is intentionally open when the host supports it, and the sandbox restricts filesystem writes.

## What it does

- Runs pi's `powershell` tool inside an MXC ProcessContainer on supported Windows hosts.
- Runs pi's `bash` tool inside an MXC Bubblewrap sandbox on supported Linux hosts.
- Guards pi's `write` and `edit` tools so they only touch the project root, the OS temp directory, or explicitly granted paths.
- Provides `request_write_access` and `revoke_write_access` tools for managing additional writable paths.
  - `request_write_access` prompts the user for approval and persists approved access in the project's `.pi-mxc.toml`.
  - `revoke_write_access` removes write access for a path and its descendants without prompting.
- Protects `.pi-mxc.toml` from modification by both the sandboxed shell and pi's `write`/`edit` tools, and materializes an empty config if none exists before launching the sandboxed shell.
- Falls back to the local shell (`powershell` on Windows, `bash` on Linux) with a footer warning if MXC cannot launch, rather than blocking work.

## Requirements

- **Node.js `>=24.0.0`** — the SDK-wide minimum.
- **Windows shell sandboxing** additionally requires MXC ProcessContainer support and a Node version supported by MXC's native stdio transport:
  - Node 24.21+ on the Node 24 line, or Node 26.8+.
- **Linux shell sandboxing** requires MXC's Bubblewrap backend (`bwrap`). Installing Bubblewrap after a session starts requires a new session/reload before the sandboxed shell tool is registered. A startup smoke probe must successfully run a trivial command through the sandbox before the shell tool is overridden. Outbound network access additionally requires host `slirp4netns`:
  - Without `slirp4netns`, startup probes only the network-disabled path. If that fails, the sandbox is treated as unavailable and shell tools are left unchanged. If it succeeds, `slirp4netns` presence is rechecked on each command so a later install can enable network access.
  - With `slirp4netns`, startup probes network-on and network-off in parallel. If network-on fails while network-off succeeds, the sandbox runs with network disabled and that network-launch failure is cached for the extension runtime. If both fail, the sandbox is treated as unavailable.
  - If a network-enabled sandbox launch fails during a command, pi-mxc caches that failure for the extension runtime, retries with network disabled, and does not keep retrying network-on on subsequent commands.
- Shell sandboxing is implemented on **Windows and Linux**; macOS is not implemented yet.
  - On supported Windows hosts, `pi-mxc` removes `bash` from the active tools and activates `powershell` (MSYS2/Git Bash cannot run inside MXC ProcessContainer).
  - Sandboxed Windows commands default `GIT_SSH_COMMAND` to native Windows OpenSSH when available and `GIT_SSH_COMMAND`/`GIT_SSH` are not already set, because Git's bundled MSYS ssh cannot run under MXC.
  - On supported Linux hosts, `pi-mxc` overrides the active `bash` tool with the sandboxed operations, preserves `shellPath` and `shellCommandPrefix` settings, and leaves the active tool list unchanged.
  - Sandboxed Linux Git commands default `GIT_SSH_COMMAND` to `ssh -F <user ~/.ssh/config, or /dev/null when absent>` when `GIT_SSH_COMMAND`/`GIT_SSH` are unset. Root-owned system SSH config files appear `nobody`-owned inside MXC's user namespace and are rejected by OpenSSH, so this bypasses system-wide SSH configuration. Plain `ssh` inside the sandbox still fails for the same ownership reason unless invoked with `-F`.
  - On unsupported hosts, the existing shell tools are left unchanged and a footer warning says shell execution is not sandboxed.
  - The `write`/`edit` guard and both permission tools remain active regardless of shell sandbox support.

## Install

Once published:

```bash
pi install npm:pi-mxc
```

Or install directly from the repository:

```bash
pi install git:github.com/JerryAZR/pi-mxc
```

For local development, install the package directory directly:

```bash
pi install ./path/to/pi-mxc
```

## Permissions model

By default, sandboxed processes and pi's `write`/`edit` tools may write to:

- the project root (`cwd`), including all descendants;
- the OS temp directory;
- any path in the project's granted scopes.

A grant covers a path region: the granted path and its descendants. While the granted path is a regular file, it behaves like an exact-file grant in practice because files have no descendants.

MXC's filesystem policy only supports path-based grants, with no file-scoped grant kind. As a result, exact-file-only enforcement is not possible at the sandbox level: if a granted regular-file path is later replaced by a directory — or a granted missing path is later created as a directory — its descendants fall under the same grant. pi-mxc does not promise stricter exact-file semantics while MXC has this limitation.

Granted scopes are persisted at:

```text
<project-root>/.pi-mxc.toml
```

Example:

```toml
version = 1
whitelist = [
  "/absolute/path/to/a/file.txt",
  "/absolute/path/to/a/directory",
]
```

All stored paths are absolute. The `whitelist` field name is retained for config compatibility; effective access is the union of default roots and these granted scopes, with nested scopes canonicalized to their broader parent. Request new access through `request_write_access` rather than editing the file from a sandboxed process.

Config errors — invalid content as well as read/write failures — are reported in the footer and treated as empty while keeping the default project/temp roots writable. They do not widen access. The config path must be a regular file; a symbolic link at `.pi-mxc.toml` is treated as a config error and rejected by `request_write_access`/`revoke_write_access` without modifying its target.

The config file itself is always read-only to sandboxed processes and blocked by the `write`/`edit` guard. If `.pi-mxc.toml` does not exist before a sandboxed shell command runs, pi-mxc initializes an empty config so the sandbox can mount it read-only. On Linux, granted paths that do not currently exist are omitted from the shell sandbox policy until they exist; pi's `write`/`edit` tools can still create them, and the next shell launch picks them up.

### Network and UI

- Network access is intentionally open when the host supports it.
- Clipboard and synthetic input injection are disabled inside the sandboxed shell.

## Tools

### `request_write_access`

Parameters:

- `paths`: one or more file or directory paths.
- `reason` (optional): shown to the user when requesting access.

Behavior:

- Already-writable paths are reported as `already writable` and do not prompt.
- Existing files or directories can be requested.
- A missing path can be requested if its immediate parent directory exists.
- The user is prompted for approval; approved access persists.
- A granted path covers that path and all descendants. Granting a parent supersedes narrower descendant grants; requesting a child that is already covered by a broader grant is a no-op.
- If several requested paths are nested, only the broader scope is presented for approval.
- The protected `.pi-mxc.toml` path is rejected without prompting.

### `revoke_write_access`

Parameters:

- `paths`: one or more file or directory paths.

Behavior:

- Revokes write access for the requested path and descendants without approval.
- If a path is only writable through a broader grant, reports `covered_by_ancestor` and does not remove the broader grant; revoke that ancestor explicitly instead.
- Default writable roots cannot be revoked. Revoking a path under a default root reports `permanently writable`; revoking an ancestor containing a default root reports `partially revoked` with the remaining writable roots.
- Repeating a revocation is idempotent.

## Status messages

Session status appears in pi's footer under the `pi-mxc` key. When multiple issues are present, the displayed priority is:

1. Shell availability (`availability`)
2. Sandbox/MXC errors (`sandbox`)
3. Config errors (`config`)
4. Network degradation such as missing `slirp4netns` on Linux (`network`)

If MXC is unavailable, the local shell (`powershell` on Windows, `bash` on Linux) runs without the sandbox and the footer reports that it is unsandboxed. The user can decide whether to continue. On Linux, if `slirp4netns` is missing or the startup network-on probe failed, the footer reports that shell network access is disabled in the sandbox. A missing `slirp4netns` is rechecked per command and the warning clears on the next successful launch once the dependency is available; a cached network-on launch failure remains disabled for the extension runtime. Backend availability and Node-version support are session-scoped.

## Development

```bash
npm install
npm run check
```

`npm run check` typechecks the package and runs the test suite with Node's built-in test runner. Integration tests that need MXC are automatically skipped when the platform capability gate reports no supported sandbox.

## Limitations

- Shell sandboxing on macOS is not implemented yet; shell tools are left unchanged with a footer warning.
- `bash` is disabled on supported Windows hosts because MSYS2/Git Bash cannot run under MXC ProcessContainer; `powershell` is used instead.
- Network access is unrestricted by design where the backend allows it. On Linux, MXC's Bubblewrap backend requires `slirp4netns` for outbound networking and cannot allow host ingress, so shell network access is disabled with a footer warning when `slirp4netns` is unavailable or the network-enabled probe/launch fails.
- When MXC cannot launch, shell commands fall back to an unsandboxed local shell instead of being blocked.
- On Linux, MXC requires every policy path to exist. Missing granted paths are omitted from the shell policy until they exist, and `.pi-mxc.toml` is initialized empty when absent so it can be mounted read-only.
- On Linux, reads are enabled by mounting accessible top-level host paths read-only, except `/dev` (MXC's synthetic device tree) and paths that are explicitly writable. Writable paths override their read-only ancestors.
- On Linux, root-owned `/etc/ssh` system configuration is rejected by OpenSSH inside the sandbox because host UID 0 appears as `nobody` in MXC's user namespace. Git SSH works through the user-config `-F` workaround above, losing system-wide SSH config; raw `ssh` requires `-F` explicitly.
- The config file is project-scoped; approved grants persist, and there are no deny rules or subdirectory carve-outs while a broader grant is active.
- MXC grants are path-based, not file-scoped. Exact-file-only enforcement is not promised; replacing or creating a granted path as a directory covers its descendants.

## License

[MIT](LICENSE)
