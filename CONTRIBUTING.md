# Contributing to EasyDatabase

Thanks for helping out! EasyDatabase is licensed under the
[GNU AGPL-3.0](LICENSE). The maintainer also offers separate commercial
licenses (for example for paid "Pro" features), so contributions need a
Contributor License Agreement (CLA).

## Contributor License Agreement

"Contribution" means any code, documentation or other material you submit to
this project. "Maintainer" means the project owner (GitHub user `hieuvu0611`).

By submitting a Contribution (for example, a pull request) you agree that:

1. **Ownership.** You keep the copyright in your Contribution.
2. **Copyright license.** You grant the Maintainer a perpetual, worldwide,
   non-exclusive, royalty-free, irrevocable license to use, reproduce, modify,
   publicly display, distribute and sublicense your Contribution under **any**
   license, including proprietary commercial licenses. Your Contribution is also
   released to everyone under the [AGPL-3.0](LICENSE) as part of this project.
3. **Patent license.** You grant the Maintainer and all recipients a perpetual,
   worldwide, royalty-free, irrevocable patent license to make, use, sell and
   distribute your Contribution, limited to patent claims you own that your
   Contribution necessarily infringes.
4. **Your right to contribute.** You wrote the Contribution or otherwise have
   the right to submit it under these terms. If your employer has rights to
   code you write, you have their permission. You will not submit code taken
   from a source whose license is incompatible with the AGPL-3.0.
5. **No warranty, no obligation.** Contributions are provided "as is". The
   Maintainer is not obliged to accept or use any Contribution.

To sign, add this line to your pull request description:

```
I have read and agree to the CLA in CONTRIBUTING.md.
```

Pull requests without it cannot be merged. Companies contributing on behalf of
employees should contact the Maintainer first.

## Development

```bash
bun install
bun run tauri dev        # full app
bun run typecheck && bun run lint && bun run test:run
cd src-tauri && cargo check && cargo test
```

Keep changes focused, add tests for new behavior, and put user-facing strings
in the i18n files (English and Vietnamese).
