# Changelog

All notable changes to this project are documented in this file.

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
