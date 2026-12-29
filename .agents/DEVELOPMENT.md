# Taro development commands

Run commands from the workspace root with the pnpm version pinned in the
[root package.json](../package.json). Keep Taro packages compatible with
its full `engines.node` range, including supported Node.js 20 releases.

For TypeScript scripts and tests in [`.agents`](package.json) and
[`.github/scripts`](../.github/scripts/package.json), use Node.js 24.3 or
later (recommended) or Node.js 22.18 or later on the 22.x line. These
versions run `.ts` files directly without the experimental warning on
stderr. Use the project-specific [type checks below](#choose-checks-by-change)
to catch type errors.

## Install and build

For the Rspack suites, use the same preparation as the
[Copilot setup workflow](../.github/workflows/copilot-setup-steps.yml).
The install skips lifecycle hooks, including the CLI's global plugin
installation. The script builds the workspace packages needed by the tests.

```sh
pnpm -r install --frozen-lockfile --ignore-scripts
bash .agents/skills/taro-rspack-validation/scripts/prepare.sh
```

For general development, use `pnpm -r install --frozen-lockfile` and
`pnpm build`. Use `pnpm build:serial` on memory-constrained machines.
The full build can regenerate tracked H5 and Harmony API definitions.
Inspect `git status --short` before and after the build.

## Choose checks by change

Start with the [local validation plan](maintenance/README.md#plan) for a
mixed diff. Run focused checks before broad suites and record any gaps.

- **Public declarations** — Run `pnpm exec tsc -p .agents/maintenance/tsconfig.types.json` to check
  [consumer fixtures](../tests/types) without emitting JS. Add a rejected
  input alongside accepted calls. This skips declaration internals.
- **Agent configuration** — Run `node --test .agents/maintenance/tests/*.test.ts` and `pnpm exec tsc -p .agents/maintenance/tsconfig.json --noEmit`
  for path matching, metadata, links, documented scripts and report logic.
- **Issue triage** — Run `node --test .github/scripts/tests/*.test.ts` and
  `pnpm exec tsc -p .github/scripts/tsconfig.json --noEmit`. The integration
  tests use simulated GitHub and model responses, including publication
  failures. They need no credentials or network access.
- **Rspack runner** — Follow the [Rspack skill](skills/taro-rspack-validation/SKILL.md)
  for incremental builds and Vitest.
- **CLI** — Build dependencies with `pnpm --filter-prod '@tarojs/service...' run build`,
  then run `pnpm --filter @tarojs/cli build`. For Node version handling, run
  `pnpm --filter @tarojs/cli test --runInBand node-version.spec.ts`.
- **Project generator or native binding** — With Rust installed, run
  `cargo test -p taro_init`, `pnpm build:binding:debug` and `pnpm test:binding`.
  Check generated projects when editing templates.
- **SWC plugin source** — Run `cargo test-swc-plugins`, then follow the WASM
  steps below before exercising a consumer.
- **Other packages** — Run the affected package's `build` and `test:ci` scripts
  where available, then `pnpm lint` for package source changes.

## Test local SWC changes

The helper reads WASM files from `packages/taro-helper/swc`. After building
the JS packages, compile and install the plugins from this checkout.
The Rust toolchain needs the `wasm32-wasip1` target.

```sh
cargo build-swc-plugins
cp target/wasm32-wasip1/release/swc_plugin_*.wasm packages/taro-helper/swc/
```

Reapply the copy after a regular local helper build, which restores the
checked-in plugin backups. The Rspack preparation script preserves installed plugins.

## Issue triage boundaries

Use the [local issue plan](maintenance/docs/triage.md) to inspect label
conflicts, compiler and platform hints, related issues and fixed prompts
without contacting any service. Use [offline previews](maintenance/docs/preview.md)
for the JSON contracts and proposed writes. The GitHub adapter needs a
repository credential to read an issue and search up to nine results. It ranks up to eight eligible
candidates and leaves label writes to the existing labeler. Search failures
still allow prompts for missing bug details. Only the bot's marked comment
can be updated. An unchanged plan skips inference and publication. If the
comment scan fails or exceeds five pages, publication stops. Empty plans
leave earlier comments intact. Concurrent runs can still race on creation.
GitHub read or publication failures are surfaced. Set `TRIAGE_DRY_RUN=true`
for GitHub reads with a rule preview and no inference or publication.
It still checks existing bot comments. Only the literal values `true`
and `false` are recognized when the variable is defined.

The checked-in caller uses `GITHUB_TOKEN`. To separate access in another
trusted caller, supply `TRIAGE_READ_TOKEN` and, for publication only,
a distinct `TRIAGE_WRITE_TOKEN`. Setting either disables the legacy token
fallback. Assign only read access to the former and issue comment write
access to the latter. The adapter can check token equality but cannot
verify the actual grants. It never accepts a caller-provided comment body.
Keep the dependency-free triage rules in the sparse script directory
until the workflow can load other paths. The local CLI imports those same
rules and never invokes the GitHub publisher.

No model is needed. The adapter ignores legacy endpoint and model defaults.
Optional reranking requires all of the following inputs from a trusted caller.

- Set `TRIAGE_AI_ENABLED=true`, an explicit `TRIAGE_MODEL` and an HTTPS
  `TRIAGE_ENDPOINT`. Set `TRIAGE_MODEL_FORMAT` to `chat-completions`
  (default) or `responses`. Other values keep the rule order. For a new
  format, trusted code can pass a pure `ModelCodec` to `rankWithModel`.
  Only the transport controls the endpoint, credentials and request limits.
  List approved exact hostnames
  in `TRIAGE_ALLOWED_HOSTS`, separated by commas. Redirects are disabled.
- Supply an independent inference-only `TRIAGE_MODEL_TOKEN` as a secret.
  The repository token is never sent to a model. Review the external data
  policy before allowing titles to leave GitHub.
- Only two or three high-confidence matches qualify. One request can reorder
  them using bounded titles and candidate numbers. Invalid replies, timeouts
  and rate limits keep the rule order. No model text reaches a comment.
- The adapter emits version 1 JSON identifying its rule order, final order,
  search and model status. For [paired evaluation](maintenance/docs/triage-replay.md),
  record `result.related` as `aiOrder` only when
  `provenance.modelStatus` is `applied`. Retain a redacted input snapshot
  separately. Generated comments contain no provider details.

The checked-in workflow does not pass the opt-in or the separate secret.
Before changing deployment, remove model defaults and the unused models
permission. Disable checkout credential persistence, route each form to a
single labeler and verify platform label names before mapping new targets.
Keep final approval with maintainers and remove full context logging from
automatic review. Run the
[offline automation audit](maintenance/docs/automation-audit.md) to review
these settings in the local workflow files.
