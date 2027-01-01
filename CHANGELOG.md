# Changelog

All notable changes to this project are documented in this file.

## [0.3.0] - 2027-01-01

### Added

- Linux shell sandboxing through MXC's Bubblewrap backend. `pi-mxc` now overrides the active `bash` tool with sandboxed operations and leaves the active tool list unchanged.
- Linux startup smoke probe validates actual Bubblewrap launch before the shell tool is overridden. It always probes network-off first, adds a parallel network-on probe when `slirp4netns` is present, and caches explicit network support state so late `slirp4netns` availability and failed network-enabled launches do not leave network support unresolved or repeatedly fail. Probe launches are bounded by a timeout.
- Linux network degradation handling: when `slirp4netns` is missing, commands still run sandboxed with network denied and the footer reports the degradation. The warning clears on the next successful launch once `slirp4netns` becomes available.
- `ensureConfigExists` initializes an empty `.pi-mxc.toml` before launching the sandboxed shell so the config can be mounted read-only.
- Linux integration coverage for shell policy, config protection, grant reloading, timeouts, abort signals, and symlink escapes.
- Shell orchestration coverage for local-shell fallback and status reporting.
- Linux bash sandbox preserves pi's `shellPath` and `shellCommandPrefix` settings.
- Linux bash commands default `GIT_SSH_COMMAND` to a user-owned `ssh -F` config (or `/dev/null`) to avoid OpenSSH rejecting root-owned system config files inside MXC's user namespace.
- Network-enabled Linux launches retry once with network disabled before falling back to the local shell.

### Changed

- MXC filesystem policies on Linux now adapt to Bubblewrap's constraints: policy paths must exist, `/` expands to accessible top-level read-only roots except `/dev`, exact writable roots are not shadowed by read-only ancestors, and missing grants are omitted until they exist.
- Linux command lines are POSIX-quoted for MXC's argv parser.
- `compilePolicy` is now a pure request assembler; launch-time filesystem adaptation happens in shell orchestration through the Linux-specific filesystem adapter.
- Config initialization uses exclusive create without reading the config first; shell launch performs one config load.
- Config paths that are symbolic links are rejected as config errors and never modified through the config path.

### Documentation

- Documented Linux requirements, Bubblewrap/slirp4netns behavior, config initialization, and updated limitations.

## [0.2.1] - 2026-12-31

### Fixed

- Sandboxed Windows shell commands now pass forward-slash paths to `GIT_SSH_COMMAND`, so Git for Windows executes native OpenSSH directly instead of invoking MSYS `sh.exe`, which cannot run under MXC ProcessContainer.

### CI

- The publish workflow now runs the reusable CI workflow (Ubuntu and Windows) and only publishes after both checks pass.
- Added MXC integration coverage for sandboxed Git SSH behavior.

## [0.2.0] - 2026-12-31

### Changed

- Replaced the `edit_permissions` tool with `request_write_access` and `revoke_write_access`.
- Write access is now managed as path-region scopes: granting a path covers that path and its descendants.
- Granting a broader path supersedes narrower descendant grants; granting an already-covered path is a no-op.
- Revoking a path removes grants at or below it and reports when access cannot be revoked (`covered_by_ancestor`, default writable roots, or partial revocation).
- Effective policy now uses canonical scope management for write/edit guarding, permission updates, and MXC policy export.
- Sandboxed Windows shell commands default `GIT_SSH_COMMAND` to native Windows OpenSSH when it is available and the user has not configured Git SSH.

### Documentation

- Documented MXC's path-based grant limitation: exact-file-only enforcement is not possible while MXC lacks file-scoped grants.
- Updated README permission model, tool documentation, status behavior, and limitations.

## [0.1.0]

- Initial release.
