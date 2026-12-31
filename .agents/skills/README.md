# Writing a Taro skill

Use a skill when a recurring task has a specific trigger, several steps and
a result another maintainer can verify. Before adding one, check whether a
current skill can cover the case with another example.

| Need                                                        | Where it belongs                                |
| ----------------------------------------------------------- | ----------------------------------------------- |
| A rule shared by contributors and agents                    | [Root guide](../../AGENTS.md)                   |
| A check specific to files or packages                       | [Path instructions](../../.github/instructions) |
| A repeated investigation with inputs, commands and evidence | A skill in this directory                       |
| A role with a particular set of tools                       | [Portable roles](../roles)                      |
| A deterministic check on existing evidence                  | [Maintenance reports](../maintenance/README.md) |

## Author and verify

1. Create `taro-<task>/SKILL.md`. Match the YAML `name` to the directory.
   Use the `description` to identify the trigger and expected outcome.
   Name the relevant package or platform when it narrows the scope.
2. Start with the minimum required input and one observable behavior.
   Link to [workspace preparation](../DEVELOPMENT.md) and identify any
   generated files, native artifacts or fixture dependencies.
3. Show a focused check and a control, including what a failure means.
   Put reusable scripts in the skill's `scripts/` directory and link to
   them. Specify cleanup for temporary projects and watchers.
4. Test the instructions on a real case. Check a nearby task that should
   use another skill. For example, [runner comparison](taro-runner-compatibility/SKILL.md)
   needs the same fixture on two runners. [Rspack validation](taro-rspack-validation/SKILL.md)
   alone covers a change confined to the Rspack package.
5. Link the skill at the point where a maintainer needs it. Run
   `node --test .agents/maintenance/tests/*.test.ts` to check the repository
   guidance. Record commands, observed results and untested targets.
