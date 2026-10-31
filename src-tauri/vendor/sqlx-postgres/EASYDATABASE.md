# SQLx PostgreSQL patch

This directory contains `sqlx-postgres` 0.8.6 from crates.io, under the included
MIT and Apache-2.0 licenses. EasyDatabase adds `PgCancelToken` to send a
PostgreSQL protocol CancelRequest through the existing socket and TLS setup.
The token uses the frontend connection's backend key, allowing transaction
poolers to route cancellation without changing the script's transaction scope.

When upgrading SQLx, review and port the patch in `src/connection/mod.rs` and
`src/lib.rs`, or remove this override if the upstream driver supports the same
operation. Run the PostgreSQL and transaction-pooler cancellation tests.
`src/type_info.rs` is split into included files without behavioral changes to
keep the vendored source within the project's file-size limit.
