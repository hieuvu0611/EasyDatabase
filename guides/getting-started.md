# Getting started

## 1. Install or build

Download the appropriate installer from [easydatabase.app](https://easydatabase.app/#download) or [GitHub Releases](https://github.com/hieuvu0611/EasyDatabase/releases). For an unreleased build, follow [Build from source](../README.md#build-from-source). The app is a desktop application; the frontend-only development server does not provide database access on its own.

Current automated release targets are macOS on Apple Silicon and Intel, Windows x64, and Linux x64. Release installers are not yet OS code-signed or notarized (in-app auto-updates are verified with a minisign signature). See [Security and privacy](security-and-privacy.md) before using an installer or connecting to sensitive data.

## 2. Add a connection

1. Open EasyDatabase and select **New Connection**.
2. Choose PostgreSQL, MySQL, MongoDB or Redis and enter a connection name.
3. For PostgreSQL and MySQL, provide host, port, database, username and password. For MongoDB, enter the connection URI. Redis can be configured with its host and port.
4. Review the connection's SSL/TLS, SSH and read-only options as appropriate. Redis connections requiring TLS (`rediss://`) are currently refused; use a secure tunnel where appropriate.
5. Select **Test Connection**. If it succeeds, select **Save & Connect**. For an existing connection, select it in the explorer to connect.

Check the server address, credentials, network access, database permissions and TLS settings if a connection fails. The URL form reports options it cannot preserve: review those notices rather than assuming every URL parameter applies.

## 3. Explore and query

Expand a connected database or schema in the explorer and open a table or collection. Use the table view to inspect data and structure. Open a SQL console from the connection menu for PostgreSQL or MySQL; start with `SELECT 1;` to verify a query can run. MongoDB and Redis have engine-specific operations rather than SQL semantics.

MongoDB document filters, projections and sorts accept JSON and shell-style data literals such as `{ _id: ObjectId("507f1f77bcf86cd799439011") }`. JavaScript expressions and arbitrary function calls are not supported. Quote large integers in `NumberLong("9223372036854775807")` to preserve their exact value.

Grid edits, SQL statements, imports and restores can change data. Use a disposable database while learning, inspect generated statements, and check that you have a restorable backup before changing important data. Read-only connection settings are available in the connection dialog.

## 4. Optional AI and MCP

AI features require a configured provider or local model. Schema context and, depending on settings and the action, result rows may be sent to that provider. Review **Settings > Privacy & MCP** before enabling or using them.

The local MCP endpoint is normally `http://127.0.0.1:3456/mcp` while the application is running. Copy the connection snippet from **Settings > Privacy & MCP** for a compatible client. Review the access rules there before connecting a client: read access is enabled by default for a new installation. See [Security and privacy](security-and-privacy.md) for the local-server trust boundary and default settings.

## Known limitations

- Engine-specific features differ; Redis TLS is not currently supported.
- SQL transfer rejects some structures containing nested PostgreSQL `money` values when it cannot preserve them safely, including arrays of composites containing `money`.
- Release installers are not yet OS code-signed or notarized (in-app auto-updates are verified with a minisign signature).
- Report connection errors and the steps needed to reproduce them without posting credentials, connection strings with passwords, query results or private database schemas.
