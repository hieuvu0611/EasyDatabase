# Plan: PR 32 PostgreSQL review fixes

**Source:** PR #32 review threads on nested money and array lower bounds, reviewed at `0ca0fc65a0b6a66b96fbc1544d5188c0528dac25`.
**Complexity:** Large, because values cross decoding, editing, and export paths.

## Goal and scope

Prevent incorrect display/export and silent data changes for PostgreSQL money nested in structured types and arrays with non-default lower bounds. Recheck the earlier money fix and affected review comments. The installer checksum enhancement is outside this plan; the current documentation discloses its absence.

## Existing patterns

| Concern | Evidence | Pattern |
| --- | --- | --- |
| Binary decoding | `src-tauri/src/drivers/postgres_decode.rs:92` and `:607` | Decode values in the PostgreSQL driver. Array dimension lengths are read, but lower bounds are discarded. |
| Money scale | `src-tauri/src/drivers/postgres_decode.rs:267`, `src-tauri/src/drivers/postgres_exec.rs:257` | Scale is discovered from the connection and currently applied only to top-level money columns. |
| Type metadata | `src-tauri/src/drivers/postgres_nested_transfer.rs:16` | Recursive catalog traversal already follows domains, arrays, composites and ranges; reuse or extract it where appropriate. |
| Writes | `src-tauri/src/drivers/postgres_write.rs:66`, `src-tauri/src/drivers/postgres_types.rs:80` | Single and batch updates use bound values, quoted identifiers and existing error propagation. |
| Live tests | `src-tauri/src/drivers/postgres_write_live_tests.rs:111`, `src-tauri/src/drivers/postgres_transfer_live_tests.rs:266` | Ignored tests use a disposable PostgreSQL database and check stored values. |

## Tasks

- [x] **Establish regression coverage.** Add ignored live tests using a disposable PostgreSQL database and installed `ja_JP.utf8`, `de_DE.utf8`, and `C` locales. Assert that a composite containing `1250::money` displays and exports `1250` under `ja_JP`, and that editing a different field does not change its numeric value. Cover nested composite/array and domain cases, NULLs, and zero- and two-fraction locales. For array bounds, start with `SELECT '[0:2]={1,2,3}'::int[]` and a multidimensional array with a negative lower bound; after an edit, assert `array_dims` and elements remain correct, or that the operation fails explicitly without changes. Exercise single and batch edits and verify batch rollback. Run the tests before the fix to document the failures.
- [x] **Fix money decoding and export.** Trace `run_query`, table display and `stream_table` so scale is obtained on the same session that yields the values, including structured columns. Apply it at each money value while preserving type identity through recursive decoding; do not rescale unrelated text or numbers. Make scale lookup failure explicit instead of falling back to an incorrect value. Validate nested domains, arrays, composites and ranges; where type information is insufficient, report an explicit error rather than outputting a guessed amount. Verify existing SQL transfer and compare behavior stays unchanged.
- [x] **Make structured writes safe.** Reuse the existing type traversal to identify nested money. Encode values in a locale-independent way and reject precision loss, or explicitly reject a structured write when lossless conversion cannot be established. Apply the protection to insert, update, batch, bulk and values used for row identity or expected values, without relying solely on UI checks. Verify failed batch operations roll back and normal non-money structured edits still succeed.
- [x] **Preserve array bounds or fail safely.** Carry dimension bounds and element types through the result/edit contract and serialize them back, including multidimensional arrays and arrays nested in composites. If a complete round trip is not practical, reject any write or identity comparison for which original bounds cannot be established safely; the decision must account for concurrent updates atomically and must not reject unrelated column edits. Preserve SQL NULL, empty arrays and normal 1-based arrays. Do not infer original bounds from a plain JSON array. Cover export and read-only result compatibility.
- [x] **Recheck the previously addressed comments.** Run the existing locale-sensitive money write test, text-control decoding tests, Mongo upsert authorization test, and Mongo date parser tests. Verify whether scalar money, money arrays, domains and primary keys use the guarded conversion in all relevant write paths. Record any missing locale, service or skipped test rather than claiming it passed. Do not resolve threads or post to GitHub without a separate instruction.
- [x] **Final validation.** Run `cargo fmt --check`, `cargo clippy --locked --all-targets -- -D warnings`, and `cargo test --locked` in `src-tauri`; run the focused ignored live tests with `ED_TRANSFER_TEST_PG_URL` set to a disposable instance. If the frontend contract changes, update all affected consumers and localization, then run `pnpm build`, `pnpm lint`, and `pnpm test --run`. Record results and skipped checks.

## Expected files

Primary candidates are `src-tauri/src/drivers/postgres_decode.rs`, `postgres_exec.rs`, `postgres.rs`, `postgres_write.rs`, `postgres_write_types.rs`, `postgres_types.rs`, and `postgres_nested_transfer.rs`, plus focused existing test modules. A boundary representation change may require the corresponding model and grid files; identify those consumers before editing. Split any growing module to remain below the 800-line hard limit. No new dependency is assumed.

## Risks and acceptance

| Risk | Likelihood | Mitigation |
| --- | --- | --- |
| Corruption from nested values or unknown types | High for affected values | Preserve metadata end to end or explicitly reject unsafe operations; test real stored values. |
| Race between checking bounds and writing | Medium | Keep the check and write atomic; test concurrency or explain the guarantee. |
| Result contract changes affect other engines or clients | Medium | Keep PostgreSQL-specific handling in the driver; trace all boundary consumers and test compatibility. |
| Locale or live database unavailable | Medium | Mark live checks blocked with exact missing prerequisite; never count ignored tests as passed. |

Done means the regression cases pass or explicitly fail safely without changing data, supported common edits still work, required checks pass, and the two open review threads have an evidence-backed disposition. Existing unrelated changes must remain untouched.

## Execution outcome

Implemented in commit `2eb8463`. Structured PostgreSQL money and nested arrays are rejected on writes when their original values cannot be reconstructed safely; unsupported money multiranges are rejected for display and export. PostgreSQL 16 integration tests, Rust checks, frontend build, lint and tests passed. Temporary test containers, volumes and build directories were removed. GitHub CI is tracked separately on the PR.
