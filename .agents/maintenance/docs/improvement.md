# From a fix to the next investigation

Run these reports from a trusted Taro checkout. Use redacted local inputs.
They print suggestions and evidence gaps. They never execute a suggested
test, publish data, update a guide or contact a model. Use the
[report interface](../../README.md#discovery) for discovery and automation.
The [backlog](backlog.md) lists proposed extensions.

## Case drafts

```sh
printf '%s\n' '{"files":["packages/taro-runtime/src/dom/element.ts"],"limit":10}' |
  node .agents/maintenance/src/report.ts case-drafts -
```

Use the same input as [history](../README.md#related-fixes). Give existing
`replayIds` to [replay](experiments.md#historical-replay). The remaining
ranked fixes yield candidate source and test paths, parent and fix revisions
and explicit issue references. Inspect `gaps` for broad or incomplete patches.
A shallow checkout can omit fixes.

Before adding a draft to `replayCases` in [evaluation.ts](../src/evaluation.ts),
verify the symptom against its parent, narrow the paths, supply three
plausible causes and the one-based correct index. Use `issue` only for a
confirmed issue. Omit `base` and `issues` from the reviewed entry.
Run [case admission](trials.md#case-admission) before inclusion. Verify
the new entry with replay and a control. Keep drafts out of blind prompts.

## Skill feedback

Run `node .agents/maintenance/src/report.ts coach "$inputs/feedback.json"`.
Provide `selection` with the input to [triggers](experiments.md#skill-selection),
`trial` with the input to [experiment](experiments.md#paired-runs), or both.
Scores are recomputed. Review trigger boundaries for extra selections and
add positive examples for misses. Lost source, cause or test scores identify
which part of a trial to examine. Repeat incomplete pairs. Recheck both
the example and a negative control before editing any skill.

## Budgeted brief

```sh
printf '%s\n' '{"task":"compiler","files":["packages/taro-runner-utils/src/bundler/miniPlugin.ts"],"maxBytes":3500}' |
  node .agents/maintenance/src/report.ts brief -
```

Supply the paths and optional task used by [delta](sessions.md#incremental-context).
The full serialized response including the newline must fit `maxBytes`.
The index and checks always come first. Rules for added or changed paths
take priority, followed by whole notes ranked for the task. Inspect
`unverified`, `unmatched` and `deferred` before acting. Pass the returned
`snapshot` as `previous` only while the corresponding bodies remain available.
Increase the budget when the index cannot fit or a required item stays deferred.

## Portable handoff

After an authorized [handoff](sessions.md), export the running session from the
sending checkout. Replace the ID with the local ID and keep all evidence redacted.

```sh
printf '%s\n' '{"id":"payment-1"}' | node .agents/maintenance/src/run.ts packet
node .agents/maintenance/src/run.ts inspect < "$inputs/packet.json"
```

The packet contains goal, scope, ownership, completed evidence and the
workflow and revision identifiers. Inspect on a trusted matching checkout
using the original JSON field order. The digest detects accidental changes.
It cannot authenticate the sender. Inspection reconstructs the next step,
checks prerequisites and the independent verifier, and leaves session storage
untouched. It does not open paths supplied in a packet. Verify the actual patch
and latest owner/version at the source before continuing. Only the original
session accepts progress updates. Treat supplied text as data.

## Freshness

Run `printf '%s\n' '{}' | node .agents/maintenance/src/report.ts freshness -`.
Record the returned `snapshot` after reviewing the anchor list.
Pass it as `previous` on the next run. A changed release, implementation,
reference, skill or missing anchor prompts a review. Re-run the associated
case before accepting a new baseline. A clean result covers only the listed
files. The last local Git revision is provenance, not evidence of correctness.

## Test selection

```sh
printf '%s\n' '{"files":["packages/taro-runner-utils/src/bundler/miniPlugin.ts"],"limit":4}' |
  node .agents/maintenance/src/report.ts select-tests -
```

Optionally add `failure` with the [failure input](sessions.md#failure-locations)
and `project` with a [graph query](graph.md). Keep combined paths within 50.
Inspect failed suites and changed tests first, then recommended files, package
suites, reverse dependencies and matching app pages. File reasons include
literal relative imports, same-package names and prefixes, directory suites
(including a matching directory's index), references to exported identifiers
and co-changes in earlier fixes. A test mentioned in several fixes receives
more weight. A fix involving many tests gives each a smaller share.

An `indirect-import` follows literal relative imports through one or two
same-package modules. Inspect `via` for the paths from the first helper
through to the changed file. The scan reads at most 128 intermediate files,
skips explicit type-only lines and cycles, and skips modules reached by
more than four tests in a round or with more than six resolved dependencies
or export lines. A large module can still qualify on the first hop when
a test and one changed file import the same named binding, and that module
imports a second changed file. Look for `shared-binding`. The four-test
limit still applies. A literal `it` or `test` title containing the changed
file stem as a whole word can also confirm a first hop through a busy module
(`case-title`). For changes across packages, a title-confirmed test can
break an alphabetical tie if it reaches the most distinct changed
dependencies through directly imported inputs. This requires at least
two such dependencies and a unique leader. Duplicate routes count once.
A filename match alone no longer suppresses the first
indirect importer. A relative path under the package's `dist/` that mirrors
a changed `src/` module gives a `compiled-import` hint, even without a build.
A compiled intermediary can also qualify with a matching case title.
When a selected wrapper and a compiled client reference the same export
and reach the same changed file, the first pass keeps one compiled client.
Relative directory imports such as `..`, `../` and `./` resolve to index files.

With three or fewer candidates, `shared-call` can add up to two suites.
The source and test must import and call the same named export of an
unchanged local dependency. Each side may use a different alias. Only one
suite may import that name from that dependency. If an existing candidate
already imports the source directly, the suite must also call another
export from the dependency. The scan skips dependencies with more than
eight importers and searches at most 16 pairs and 32 identifiers.
Single-line matches suggest related behavior without proving coverage.

If a single changed file still has no candidates, `option-case` checks
for a suite importing a named function from the same local helper. The
suite must match that function's name and call it in an expectation under
a case starting with a camel-case option initialized from a property in
the source. Only a unique match among at most eight suites qualifies.

For a single changed module, `static-call` looks for a static method call
on a class imported by name from a local dependency. A unique same-package
suite must name the class in its top-level `describe`, construct it and
call a public method declared by the changed module. For example, a node
test can observe a child insertion through a mutation observer. The scan
skips groups over 16 class names or 32 public method names.

When a changed index imports another changed module, a matching case title
can confirm the second module through either the source or compiled index.
The four-test limit still applies to that title check. An `index-member`
test imports a sibling module also imported by the changed index. Its
filename must match both the directory and the member, such as
`doctor-config.spec.ts` for `doctor/configValidator.ts`. In this case
`via` lists the shared member and index. The test may bypass the index.

For a `named-wrapper` match, the test imports a wrapper that imports the
changed file in its own directory. The suite name must combine that
directory with a whole-word prefix shared by both modules. For example,
`doctor-config` can reach `doctor/configSchema` through
`doctor/configValidator`. Check both paths in `via`.

When two to eight tests import the same changed module directly,
`dependency-name` keeps suites named after its local dependencies in the
window. For example, `event.spec.ts` can match an import of `./events`.
The dependency must resolve in the same package. Generic names such as
`utils` do not qualify. For a shared `constant` or `constants` module,
the test can also specialize by importing a named constant with a matching
prefix, such as `LOOP_STATE` for a `loop` suite.

With at most five candidates, a test identified only by an exported name
can qualify through an exact literal case title (`export-case`) or a call
on a local `dist` bundle loaded with `require` (`bundle-call`). Checking
only that a property exists does not count as calling it.

With at most one recommendation, or up to four based solely on prior
fixes, `api-call` looks for a unique local suite
named after a camel-case function or its getter. A test named
`scaleSize.spec.ts` must call `.scaleSize()` and the input must define
`scaleSize` or `getScaleSize` in that package. Groups over four candidates
are skipped. This is a textual hint and cannot establish the receiver type.

With at most three ranked tests, `px-transform` can append the tracked
PostCSS pixel conversion suite when Taro code indexes `deviceRatio` by
`designWidth`. A literal plugin import alone qualifies with at most two
candidates. This checks agreement between style and runtime conversion
rules. The plugin suite does not run the changed platform code.

For changes within one package, `entry-call` looks for tests invoking the
default function imported from the package's `src/index`. It follows up to
two import edges, skipping groups over 32 tests or a second hop through
more than 12 modules. Call counts break otherwise equal ties without fix
history. With several inputs, the scan uses the nearest reachable module.
The first pass can add up to two tests for distinct combinations of
destructured fields, limited to one extra indirect caller for multiple
inputs. A suite named after a returned field may complement these checks.
For changes spanning two to four packages, resolve each package's entry
separately. Keep this hint only for a single caller that invokes the entry
more than once and reaches a changed dependency through it.
When fix history leads the ranking, a frequent caller or an independent
earlier fix may also survive within the same window.

Within that window the first pass can also retain one higher-ranked caller
that exercises multiple combinations of two or more fields in one suite.
When the leading test has no fix history, one suite that extracts its own
named field alone can supplement broader checks.

When tests initialize a shared object with a call like `api.install(api)`,
`installed-call` tracks later calls on that receiver. Methods assigned
explicitly to the initializer parameter get `assigned-call` priority.
If such a method is present, retain at most one extra indirect client
for method diversity. These signals use literal, single-line patterns.
When no assigned call is present, break ties among installer-only callers
in the default five slots. Prefer tests exercising multiple operations
or calling a method on a returned object. A synchronous variant counts
as the same operation. Other callers keep their relative order.

For a single nested `index` change, `consumer-call` looks for tests calling
a named or namespace import from the same package or a local entry point.
The called name must be exported by one identifiable module importing
the changed index. This scan skips groups above 128 consumers. If these
calls are the only clues, keep one test per implementation in the window.
A `factory-call` is stronger evidence because the API is initialized by
a named function imported directly from the changed module. Inspect `via`
for the implementation and changed source. These are textual hints and
cannot prove that the public entry point re-exports the implementation.

For a single sibling of a nested index, `module-init` checks for a default
import instantiated at module scope. Loading the entry can run that
constructor regardless of which export the test calls. Keep up to four
suites calling exports of that index through a verified public import.
Skip larger groups and indented initializations.

For multi-file changes, scan up to four class definitions or utility
indexes. For `handler-call`, a consumer must import a class and instantiate
it with a literal `name` matching a local API export the test calls.
Simple type arguments such as `Handler<Geo.Result>` qualify. At least one
such consumer must itself be among the changed sources.

For these handlers and shared `utils/index` modules, look for a literal
failure message matching the called API, such as `getLocation:fail`, and
assertions on both `fail` and `complete`. Prefer a changed implementation
(`callback-case`) over a sibling (`shared-callback`). For a utility index,
sibling tests qualify only when at least two implementations also changed.
Skip groups above 32 candidate suites. The hints apply to the whole file
and cannot prove the assertions belong to the same case.

For cross-package coverage, `workspace-import` matches a concrete module
under a workspace package name, with an optional `src/` or `dist/` prefix.
The scan reads package names and dependencies from the same index or
historical tree as the tests. A relative test
import through one re-export in a declared consumer gives
`workspace-reexport`. By default the first pass keeps one representative
per consumer and changed module within the rank window. A test importing
several changed modules can also represent their combination
(`workspace-combination`). Check `via` for the separate routes. Multiple
paths to the same source count once. When changes span packages, a
combination from `workspace-import` or `workspace-subclass` breaks ties
after exact name matches and before prefix matches. Quoted import
statements in compiler fixtures can otherwise suggest false combinations.

A package-root import alone does not qualify. For one changed internal
module, `workspace-call` checks for an explicit named re-export from
`src/index` and a call on the imported binding, including local aliases.
It also recognizes a callable entry that invokes an imported helper,
including a named function exposed through a CommonJS entry shim.
The scan skips more than 32 importing tests or eight matching clients.
It retains the test with the most matching lines per consumer package.
The route in `via` is textual evidence and cannot establish runtime dispatch.

For sibling packages and repository tests, `workspace-relative` resolves
literal relative imports of a changed source or its mirrored `dist/` path.
For example, Rspack's mini program suite imports the compiled platform
entries. The `workspace-entry` hint follows up to two local import edges
from the matching platform's `src/index` to a changed file such as
`program.ts` or `template.ts`. Check the route in `via`. No build is needed
to discover these paths.

`workspace-subclass` follows a relative named import from another package's
`src/index` when the test extends the imported class. The entry must
forward the class by name, directly or through the source directory's
index. The scan accepts a local alias in the test and single-line exports
that preserve the name. For example, the web runner suite extends both
the web and mini program platform classes through the service entry.

Stylelint dispatches rules by name. For a changed plugin entry or rule
registry, `workspace-rule` retains local `testRule` suites that import
`ruleName` from a registered module. The first two paths in `via` identify
the rule and its registry. For a rule change, `workspace-stylelint` can
also select a config test that calls `stylelint.lint` and extends its
package's `./index` or `./index.js`. The config must list the plugin by
its manifest name and enable the rule with literal `true` or an array
starting with `true`. A change to the config itself can select that test
directly. The scan never evaluates plugins or configuration code.

For platform entries, programs, templates and CLI platform presets,
`workspace-adapter` looks for a runner suite with a compile or build
environment call and a literal `buildAdapter` value matching the target.
A uniquely named suite wins among several matches. Otherwise a single
candidate can qualify even when its filename differs from the target.
These file-level signals do not prove that the adapter reaches the call.

On cross-package changes, two direct importers with matching filenames
can tie on score and usage. With no fix history, an export reference
breaks the tie before the alphabetical fallback.

A separate `workspace-helper` hint requires a test to call at least two
named operations that the changed file imports from a helper. In this case
`via` lists the consumer wrapper, the shared helper and the changed file.
Both sides use the helper. The test may never execute the changed file.
None of these workspace hints counts as a direct import for time budgeting.

When multiple tests import the same default class, `instance-call` records
up to 16 call hints per test in `calls`. The first pass preserves distinct
methods even if the constructor is shared. When the same method is used
with both construction forms, `:empty` marks no arguments or an empty
object and `:argument` marks a single identifier or simple nonempty object.
For example, the RN style transformer tests call `transform` both with
default options and with merged configuration. The hints omit argument
values and cannot resolve variable scope, aliases or runtime dispatch.
When direct importers reference the same export, `error-assertion` can
retain a distinct single-line `rejects` or `toThrow` check in `calls`. If
that check ranks first, retain another direct reference to the same export
when available. The first pass also preserves one same-package integration
suite per changed source when the suite matches the first module in `via`,
preferring the shortest route.
For JSX or TSX changes, `jsx-prop` records distinct explicit attributes on a
referenced component. It skips common props such as `ref` and `key`, and
does not resolve spreads or multiline opening tags.

With no matches or just one same-name test, the ranker looks for a unique
additional test in the same package whose `describe` title exactly matches
the source stem, ignoring case (`suite-title`). For a changed setup file
it also pairs literal `requireActual` mock names with matching test names
(`setup-mock`). Repeated matches in different candidate files are ignored.
If a package with a changed `setup`, `jest.setup` or `vitest.setup` file
still has no ranked test, `setup-import` checks which local tests import
modules mocked with literal Jest or Vitest `mock` or `doMock` calls. A
local `requireActual` mock needs a matching test name and module leaf.
Only single-line runtime imports count. Each module must identify one
local suite. Keep the suites with the most distinct matches per package,
skipping ties of more than two.

For a single source with no candidates, `template-import` can suggest a
unique test that loads a variable filename from the exact same source
directory. The scan accepts only a simple identifier or property chain in
the final path segment. It never evaluates the expression. Neither this
hint nor an indirect edge can substitute for a direct import in a time budget.

Repeated fixes that touch the same set of production sources, including a
source outside the query, get a single vote per test (`correlated-history`).
When the earlier fix touched an input without other production sources,
the first pass can retain its group of two or three tests (`paired-tests`).
A consumer package's group also qualifies if the earlier patch touched all
of at least two input sources, modified another source in the consumer and
kept the tests in that one package. These checks use added or modified sources under package and crate `src`
directories. The historical frequency baseline keeps the original counts.

For inputs in one package, `companion-test` inspects up to 15 recent
non-merge changes touching the inputs. It considers test and refactor
patches with at most eight added or modified files and at most two tests.
With at most one recommendation and no entry callers, one patch may
supply a test from an unrepresented package, or a pair for an empty list.
With entry callers, one previously deferred caller can qualify. A feature
patch must involve a single test and no other production sources. Only
deferred indirect callers can swap positions. These patches do not count
toward fix frequency.

For changes across packages, the ranker inspects up to ten earlier non-merge
commits touching the inputs. A fix, feature or refactor must touch the exact
inputs in at least two packages and add or modify at most ten tests. Look for
new regression tests in fixes (`joint-regression`), repeated co-changes
(`joint-history`) and new integration or E2E tests in those packages
(`joint-integration`). The focused pass keeps these signals within its window.
A newly added feature test also qualifies (`joint-feature`) when the query
includes all production sources under package or crate `src` directories
from that patch and the test directly imports a same-package input from
the patch with a matching name or prefix. One such test from a package
missing in the top five can take the fifth spot. It can displace a plain
name or import match, or a root workspace importer with only one prior
fix. The displaced test remains sixth.

For a single source without historical tests or direct importers, the ranker
can suggest one same-package test via `method-calls`. Its name must match a
word in at least two distinct public method names called in the test. The
search considers up to 32 explicit public method declarations. It cannot
verify the receiver type or distinguish code from comments.

The live file search reads tracked names and the Git index. It does not
load application code. Unstaged edits to imports and exports are invisible
to this search. Symbol references are textual hints and can include comments.
Compare the file rankings with the [local replay](operations.md#test-selection).

The default `focused` strategy uses `limit` as a ceiling. It prioritizes
failed suites, changed tests and the changed page. If the window contains
test files, it keeps the leading recommendation, repeated co-changes and
representatives for each changed source's relative imports and naming clues.
A matching test name takes precedence over a directory-wide check.
When tests mention different exported identifiers from one package, inspect
`references` to see why the first pass can retain more than one test.
A source without a matching name, direct test or existing representative
can retain one indirect importer. Indirect-only candidates rank behind
existing clues. If only one history-only test survives, another test from
an independent fix can remain in the first pass.
Each affected package with a file candidate in the window retains a check.
Only the ranked window participates, so removing a redundant check leaves
a slot unused. With no file candidates, suite and page checks remain available.

For extra coverage, set `minFiles` in both `select-tests` and `recall`.
The default is 1. In focused mode a higher minimum retains additional
files by rank inside the same window. It counts pinned files and never
adds suites. Use an integer from 1 through `limit`. Available candidates
and the time budget can still leave fewer files selected.

```sh
printf '%s\n' '{"sample":"recent","limit":5,"minFiles":2}' | node .agents/maintenance/src/report.ts recall -
```

Inspect `selected` for the first pass and `deferred` for the remaining
files, suites and pages. Set `"strategy":"ranked"` to reproduce the previous
fixed window. Run appropriate deferred checks before claiming wider coverage,
especially for shared changes, failures and unresolved frames. Check missing
frames, unowned paths and consumer chains. Only suite entries come from
the trusted command list. Never execute file or page values.

Optionally set `budget.seconds` and map each exact check value to a measured
duration in `budget.durations`. Use comparable runs on the same host and
framework. The following numbers are illustrative.

```sh
printf '%s\n' '{"files":["packages/taro-runtime/src/dom/class-list.ts"],"budget":{"seconds":10,"durations":{"packages/taro-runtime/tests/class.spec.ts":3}}}' |
  node .agents/maintenance/src/report.ts select-tests -
```

The time budget applies after choosing the first pass. The report adds
durations without modeling concurrent execution or shared startup time.
Inspect `timing.unknown` and `timing.overflow` for candidates held back.
For an optional file in either group, `focused` may use the cheapest timed
file in the same window that directly imports all the same changed sources.
It skips sources already represented by selected tests. Inspect
`timing.alternatives` for the original, alternative, shared sources and cost.
This check provides partial evidence. The original stays deferred.
Resolve `requiredGaps` for failed suites, changed tests or the changed page
outside either limit. A first pass can be empty when all costs are unknown.

## API knowledge

```sh
printf '%s\n' '{"apis":["requestPayment"],"targets":["h5","weapp","alipay"]}' |
  node .agents/maintenance/src/report.ts api-knowledge -
```

Combine [API traces](api.md), [platform prerequisites](platform.md) and
historical source matches. H5 and Weapp have implementation traces. Other
listed targets retain declarations and build gaps with `untraced` status.
A missing claim is inconclusive. Replays and tests are file-level leads.
Check host behavior and a control separately.

## Runner matrix

Run `node .agents/maintenance/src/report.ts runner-matrix "$inputs/matrix.json"`.
Provide `baseline` and `candidate` arrays of [runner observations](runners.md)
from distinct revisions. Each side can contain multiple groups. Match
fixture, target, framework, mode, check and environment. Hold compiler
versions fixed for a framework comparison. Each group permits one run per
compiler on each side. A verified-to-failed transition is a regression.
Missing evidence, changed output fields and new coverage remain separate.
Review peer differences even when both versions exhibit the same discrepancy.
The report omits observed output values.

## Application references

```sh
printf '%s\n' '{"version":"4.3.3","name":"taro-app-api","reference":"payment"}' |
  node .agents/maintenance/src/report.ts app-skills -
```

Start with [application skills](experiments.md#application-skills). Read the
skill by name and request a listed reference only as needed. Keep the
returned content IDs in `seen` only for bodies actually retained. The
skill and each reference invalidate separately. An application can follow
the relative links in the installed package without the maintenance CLI.

## Monthly quality

Run `node .agents/maintenance/src/report.ts quality-trend "$inputs/months.json"`.
Supply `windows` with at least two [quality cohorts](planning.md#contribution-quality)
in increasing order. Add `month` in YYYY-MM format to each. Use a consistent
definition of AI assistance, contributor scope and follow-up interval.
Assign each PR and review to one cohort. Rates use fractions. Changes are
absolute differences from the previous supplied cohort. A null rate or
change means evidence was insufficient. Check observed and judged counts
before interpreting a shift. Follow up the listed PRs locally.
