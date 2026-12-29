# Generate a local reproduction

Use a trusted Taro checkout. Extract the framework, target and compiler
from the [bug report](../../../.github/ISSUE_TEMPLATE/bug_report.yml).
Check the effective runner before choosing a case. If a field is missing
or the project uses a custom runner, clarify it first. Keep issue text,
links, application code and credentials out of the input.

## Preview

Run from the repository root. The report returns a map of relative file
names to source text plus a command, expected observations and a control.
Previewing never writes or executes the project.

```sh
case_json='{"framework":"react","compiler":"rspack","target":"weapp","symptom":"subpackages"}'
printf '%s\n' "$case_json" | node .agents/maintenance/src/report.ts repro -
```

Use exactly these four fields.

- `framework` accepts `react` or `vue3`.
- `compiler` accepts `webpack5`, `vite` or `rspack`.
- `target` accepts `weapp`, `qq`, `swan`, `alipay`, `jd` or `tt`.
- `symptom` selects a case from the [fixtures](../../../tests/__tests__/fixtures).
  Use `entry` for a single page, `watch` for two edits of that page or
  `subpackages` for a React main page and two pages under packageA.

## Explicit export

Review the preview first. The separate exporter creates a fresh directory
under the system temporary directory and prints its path. It never accepts
a destination, installs dependencies, starts a build or opens a link.

```sh
printf '%s\n' "$case_json" | node .agents/maintenance/src/repro.ts --export
```

The manifest uses the checkout's Taro CLI version. Check that the package
versions are available and match the intended baseline. Resolve dependencies
in an isolated environment and run the reported command from the exported
directory. Keep the resolved versions fixed for the comparison. For local
unreleased changes, verify the consumer loads the built workspace packages.

This produces a starting project. Confirm the unmodified control, add the
smallest reported trigger, then repeat the same check. A successful build
only establishes emitted output. Follow the [reproduction skill](../../skills/taro-issue-reproduction/SKILL.md)
to record actual behavior on the affected host. Stop watchers and remove
only your temporary export when the investigation is complete.
