---
applyTo: 'AGENTS.md,.agents/**,.github/copilot-instructions.md,.github/agents/**,.github/instructions/**,.github/PULL_REQUEST_TEMPLATE.md,.github/rulesets/copilot-review.json,.github/workflows/copilot-setup-steps.yml'
---

# Maintaining Taro agent guidance

- Put shared rules in [AGENTS.md](../../AGENTS.md), file-specific checks in
  path instructions and repeatable investigations in [skills](../../.agents/skills/README.md).
  Link to the owning guide so build commands have one place to change.
- Keep tool access proportional to the task. For a read-only agent, describe
  how to handle incomplete evidence without executing supplied code or
  publishing results. Check any tool list change in the diff.
- Review the disabled ruleset template and setup job permissions locally.
  Distinguish repository defaults from live settings and actual review runs.
- Check the matching and nonmatching paths of each new rule and the
  suggested check in [the local planner](../../.agents/maintenance/src/instructions.ts).
  Run `node --test .agents/maintenance/tests/*.test.ts` and `pnpm exec tsc -p .agents/maintenance/tsconfig.json --noEmit` from the repository root.
  Verify changes to build commands separately in the owning package.
