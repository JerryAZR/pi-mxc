# pi-mxc

A pi extension that sandboxes shell execution with Microsoft MXC and keeps file writes inside authorized paths.

`pi-mxc` is aimed at preventing accidental or destructive writes by an agent, not at enforcing a privilege-escalation boundary. Reads are unrestricted and network access is intentionally open; the sandbox restricts filesystem writes.

## What it does

- Runs pi's `powershell` tool inside an MXC ProcessContainer on supported Windows hosts.
- Guards pi's `write` and `edit` tools so they only touch the project root, the OS temp directory, or explicitly granted paths.
- Provides `request_write_access` and `revoke_write_access` tools for managing additional writable paths.
  - `request_write_access` prompts the user for approval and persists approved access in the project's `.pi-mxc.toml`.
  - `revoke_write_access` removes write access for a path and its descendants without prompting.
- Protects `.pi-mxc.toml` from modification by both the sandboxed shell and pi's `write`/`edit` tools.
- Falls back to local PowerShell with a footer warning if MXC cannot launch, rather than blocking work.

## Requirements

- **Node.js `>=24.0.0`** — the SDK-wide minimum.
- **Windows shell sandboxing** additionally requires MXC ProcessContainer support and a Node version supported by MXC's native stdio transport:
  - Node 24.21+ on the Node 24 line, or Node 26.8+.
- Shell sandboxing is currently implemented on **Windows only**.
  - On supported Windows hosts, `pi-mxc` removes `bash` from the active tools and activates `powershell` (MSYS2/Git Bash cannot run inside MXC ProcessContainer).
  - Sandboxed commands default `GIT_SSH_COMMAND` to native Windows OpenSSH when available and `GIT_SSH_COMMAND`/`GIT_SSH` are not already set, because Git's bundled MSYS ssh cannot run under MXC.
  - On other supported/unsupported hosts, the existing shell tools are left unchanged and a footer warning says shell execution is not sandboxed.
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

Invalid config is reported in the footer and treated as empty while keeping the default project/temp roots writable. It does not widen access.

The config file itself is always read-only to sandboxed processes and blocked by the `write`/`edit` guard.

### Network and UI

- Network access is intentionally unrestricted.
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
- The config file is project-scoped; approved grants persist, and there are no deny rules or subdirectory carve-outs while a broader grant is active.
- MXC grants are path-based, not file-scoped. Exact-file-only enforcement is not promised; replacing or creating a granted path as a directory covers its descendants.

## License

[MIT](LICENSE)
