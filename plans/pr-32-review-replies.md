# PR 32 review reply drafts

These drafts have not been posted. All fixes below are on commit `2eb84636511e2016101c52c1b1931b7dda4c1543` unless otherwise noted.

## Locale-sensitive money writes

Thread: https://github.com/hieuvu0611/EasyDatabase/pull/32#discussion_r4503033351

Money writes and comparisons now cast through numeric and reject loss of precision. The error expression is guarded against premature planner evaluation. Live PostgreSQL tests cover decimal writes across monetary locales, money arrays and money-array primary keys.

## Nested money

Thread: https://github.com/hieuvu0611/EasyDatabase/pull/32#discussion_r4503033356

Structured values now decode money using the session's monetary scale, including nested composites, domains, arrays and ranges. Unsafe non-null structured writes and comparisons fail explicitly; unsupported money multiranges are rejected for display and export. Live PostgreSQL tests cover zero- and two-fraction locales, nested values and export.

## Text control characters

Thread: https://github.com/hieuvu0611/EasyDatabase/pull/32#discussion_r4503033359

Text-like fields are decoded as UTF-8 as of `0ca0fc6`. Live PostgreSQL tests now verify that control characters round-trip through text arrays and composite edits. We do not reject every text value beginning with `\x`, because that can be legitimate user text; a regression test covers a literal `\xdead` value.

## Array lower bounds

Thread: https://github.com/hieuvu0611/EasyDatabase/pull/32#discussion_r4503033363

Supported arrays retain explicit non-default bounds through display and editing. Updates check the existing bounds atomically and reject ambiguous edits; unsafe array keys, comparisons and nested forms also fail explicitly when bounds cannot be reconstructed. Live PostgreSQL tests cover distinct row identities, concurrent changes and batch rollback; a frontend test verifies that bounded literals survive the edit flow.

## CI toolchain

Thread: https://github.com/hieuvu0611/EasyDatabase/pull/32#discussion_r4503033367

CI and release workflows pin Rust 1.89.0 as of `0ca0fc6`. [CI passed](https://github.com/hieuvu0611/EasyDatabase/actions/runs/42840284077) on commit `2eb8463`.
