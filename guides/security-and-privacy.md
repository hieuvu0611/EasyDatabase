# Security and privacy

## Connections and local files

Use a database account with only the permissions needed for your task. Configure TLS verification or an SSH tunnel when appropriate for your database; Redis TLS (`rediss://`) is not supported by the current Redis driver and such connections are refused. Verify your server identity and connection settings before using real data.

Newly saved connection secrets and AI provider keys use the system keychain. Connection and application settings are stored under an `easydatabase` directory in the operating system's configuration directory. Older settings can contain legacy credentials until migration succeeds; pay attention to any migration warning and do not share configuration files. Backups, exports, query results and audit files can contain sensitive information and need their own access controls and retention policy.

## Local MCP server

The app starts an MCP server bound to loopback, normally `127.0.0.1:3456`. It is intended for trusted clients on the same machine; it is not an authenticated multi-user service. Other local processes can connect without a separate MCP login. Do not expose the port to the internet, forward it to untrusted users, or run untrusted local software alongside sensitive connections.

For a new installation, the global read-only setting is enabled and connection listing, schema/data reads, checkpoint listing and saved-query listing are allowed automatically. Writes and connection management are disabled unless configured otherwise. The connection filter defaults to all connections. You can restrict capabilities globally, by connection group or by connection in **Settings > Privacy & MCP**; permissions set to manual require approval in the application. Review your existing settings after upgrading, because migrated settings can differ from new-install defaults.

HTTP requests with opaque `null` or `file:` origins are rejected. Native local clients that do not send an `Origin` header can still connect. The MCP server listens on the configured port when the app starts; restart the app after changing it.

## AI requests

AI features are optional, but using them sends the information needed for the selected action to the configured provider. This may include prompts, selected text, SQL, schema metadata and result rows. The **Send result rows to the AI** setting is enabled by default. Review that setting and the AI metadata blacklist in **Settings > Privacy & MCP**, and inspect the context you share before submitting a request. A local model can reduce third-party disclosure, but its host and configuration remain your responsibility.

## Installers and reporting

The current release workflow produces unsigned, unnotarized installers. Scripted installers do not verify checksums or signatures. The macOS script downloads with curl without setting quarantine, so Gatekeeper will not assess the app on first launch. Windows SmartScreen behavior for the scripted install has not been verified. Download only from a source you trust and verify the provenance of a release before running it.

If you discover a security issue, use GitHub's private vulnerability reporting for this repository if it is available, or contact the maintainer through a trusted private channel. Do not include credentials or private database contents in a public issue.

## Known dependency advisory

The Rust dependency tree includes two versions of `rsa` through MySQL and SSH libraries. [RUSTSEC-2023-0071](https://rustsec.org/advisories/RUSTSEC-2023-0071.html) reports an RSA timing side channel and has no upstream patched version at the time of this review. The advisory applies to private-key operations; the exact exposure depends on how the upstream libraries use those operations. Prefer Ed25519 rather than RSA keys for SSH authentication where your server supports it, and use verified TLS for database connections. This is a mitigation, not a claim that every use of RSA in the application is exploitable or fully protected.
