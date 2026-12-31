# Local automation audit

```sh
node .agents/maintenance/src/report.ts automation-audit
```

Read the checked-in issue triage, issue labeler and auto-review workflows,
the label policy and the bug and feature forms. This offline check runs no
workflow or model and makes no changes. Each advisory finding contains a
fixed `scope` and `code`. Repeated findings within one scope are combined.

| Code | What to review |
| --- | --- |
| `disable-checkout-credentials` | Set `persist-credentials` to false where later steps need no authenticated Git access. |
| `declare-permissions`, `narrow-permissions` | Declare only the permissions needed for the job. Review implicit defaults and blanket write access. |
| `check-contents-read` | Check whether checkout needs contents read access. A job permission map replaces the workflow map. |
| `remove-models-permission`, `remove-legacy-endpoint` | Review unused Models access and legacy GitHub Models endpoint defaults in the rules-first setup. |
| `route-template` | Check that the labeler selects the indicated template. |
| `map-ascf`, `map-alipay-iot` | Compare that form's platform options with its policy keys. Confirm the intended labels with maintainers. |
| `avoid-context-log` | Log only the fields needed for diagnosis. |
| `avoid-title-approval`, `avoid-commit-approval` | Keep approval under maintainer control. PR titles and commit text are contributor inputs. |
| `replace-master` | Review action references following the moving master branch. |

The report checks literal patterns used by these workflows, including
`EVENT_TYPE` conditions, context print commands and template matrices.
It does not evaluate expressions, inspect GitHub settings or resolve remote
actions. Confirm each suggestion before planning a separate workflow change.
