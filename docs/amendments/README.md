<!-- kit: governance v0.1.0 -->
# Amendments — githubai

> The append-only log of changes to [the constitution](../constitution.md): one numbered record per amendment, with its status and what it affects.

The append-only log of changes to [the constitution](../constitution.md). Process: constitution § 7 (v1 § 8 until 0003 is ratified).

- File name: `NNNN-kebab-slug.md`, next free number, never reused. Copy [0000-template.md](0000-template.md).
- Status: `proposed` → `ratified` (PR merged) | `rejected` | `withdrawn` | `superseded`.
- Validate: `python3 <bamr87/bamr87>/tools/governance_lint.py check .`

| # | Title | Status | Affects |
| --- | --- | --- | --- |
| [0001](0001-ratify-constitution.md) | Ratify the constitution | superseded by 0003 (ratified) | whole constitution (v1, now [docs/history/v1/](../history/v1/constitution.md)) |
| [0002](0002-mission-statement.md) | Missions | superseded by 0003 (never ratified) | constitution §1; PRD §1.1; feature GHAI-007 |
| [0003](0003-constitution-v2.md) | Constitution v2 for the rebuild | proposed; the maintainer ratifies by merging | whole constitution; PRD v2; features GHAI-001 to GHAI-013 |
