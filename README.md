# pi-mxc

A pi extension that sandboxes shell execution with Microsoft MXC and keeps file writes inside authorized paths.

`pi-mxc` is aimed at preventing accidental or destructive writes by an agent, not at enforcing a privilege-escalation boundary. Reads are unrestricted and network access is intentionally open; the sandbox restricts filesystem writes.

## What it does

- Runs pi's `powershell` tool inside an MXC ProcessContainer on supported Windows hosts.
- Guards pi's `write` and `edit` tools so they only touch the project root, the OS temp directory, or explicitly whitelisted paths.
- Provides an `edit_permissions` tool so the agent can request additional writable paths.
  - `add` prompts the user for approval and persists approved paths in the project's `.pi-mxc.toml`.
  - `remove` drops entries without prompting.
- Protects `.pi-mxc.toml` from modification by both the sandboxed shell and pi's `write`/`edit` tools.
- Falls back to local PowerShell with a footer warning if MXC cannot launch, rather than blocking work.

## Requirements

- **Node.js `>=24.0.0`** — the SDK-wide minimum.
- **Windows shell sandboxing** additionally requires MXC ProcessContainer support and a Node version supported by MXC's native stdio transport:
  - Node 24.21+ on the Node 24 line, or Node 26.8+.
- Shell sandboxing is currently implemented on **Windows only**.
  - On supported Windows hosts, `pi-mxc` removes `bash` from the active tools and activates `powershell` (MSYS2/Git Bash cannot run inside MXC ProcessContainer).
  - On other supported/unsupported hosts, the existing shell tools are left unchanged and a footer warning says shell execution is not sandboxed.
  - The `write`/`edit` guard and `edit_permissions` tool remain active regardless of shell sandbox support.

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
- any path in the project whitelist.

A whitelist entry for a **file** covers only that exact path. A whitelist entry for a **directory** covers its descendants.

The whitelist is stored at:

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

All stored paths are absolute. Request new paths through the `edit_permissions` tool rather than editing the file from a sandboxed process.

Invalid config is reported in the footer and treated as an empty whitelist while keeping the default project/temp roots writable. It does not widen access.

The config file itself is always read-only to sandboxed processes and blocked by the `write`/`edit` guard.

### Network and UI

- Network access is intentionally unrestricted.
- Clipboard and synthetic input injection are disabled inside the sandboxed shell.

## Tool: `edit_permissions`

Parameters:

- `paths`: one or more file or directory paths.
- `action`: `"add"` or `"remove"`.
- `reason` (optional): shown to the user when requesting access.

Behavior:

- `add`:
  - Already-allowed paths are a no-op.
  - Existing files or directories can be requested.
  - A missing path can be requested if its immediate parent directory exists.
  - The user is prompted for approval; approved entries are stored permanently.
  - The protected `.pi-mxc.toml` path is rejected without prompting.
- `remove`:
  - Removes matching whitelist entries without approval.
  - Removing a path that is still covered by a default writable root reports that it remains writable.

## Status messages

Session status appears in pi's footer under the `pi-mxc` key. When multiple issues are present, the displayed priority is:

1. Shell availability (`availability`)
2. Sandbox/MXC errors (`sandbox`)
3. Config errors (`config`)

If MXC is unavailable, PowerShell runs locally without the sandbox and the footer reports that it is unsandboxed. The user can decide whether to continue.

## Development

```bash
npm install
npm run check
```

`npm run check` typechecks the package and runs the test suite with Node's built-in test runner. Integration tests that need MXC are automatically skipped when the platform capability gate reports no supported sandbox.

## Limitations

- Shell sandboxing on Linux and macOS is not implemented yet; shell tools are left unchanged with a footer warning.
- `bash` is disabled on supported Windows hosts because MSYS2/Git Bash cannot run under MXC ProcessContainer; `powershell` is used instead.
- Network access is unrestricted by design.
- When MXC cannot launch, shell commands fall back to unsandboxed local PowerShell instead of being blocked.
- The config file is project-scoped; there is no scope concept for whitelist additions, and approved additions persist.

## License

License selection is pending finalization before publishing (MIT or MITNC-1.1).
