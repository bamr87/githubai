<!-- kit: governance v0.1.0 -->
# 0003 — Constitution v2 for the rebuild

- **Status:** proposed
- **Date:** 2026-12-02
- **Proposed by:** Claude Code (agent), at the maintainer's explicit instruction of 2026-12-02 ("ignore any existing constitutions if needed to optimize this rebuild")
- **Ratified by:**
- **Affects:** the whole constitution (v1 §§ 1-8 replaced by v2 §§ 1-7); the PRD (v1 replaced by PRD v2, whose ids restart at FR1 and NFR1, retiring MR1 and the v1 § 1 stories); features GHAI-001, GHAI-002, GHAI-003, GHAI-004, GHAI-005, GHAI-006 and GHAI-008 (re-traced to FR30, FR46 and FR47), GHAI-007 (deprecated), GHAI-009, GHAI-010, GHAI-011, GHAI-012 and GHAI-013 (new)
- **Supersedes:** [0001](0001-ratify-constitution.md) (the v1 ratification) and [0002](0002-mission-statement.md) (the v1 missions, never ratified)
- **Related:** [ADR 0007](../adr/0007-rebuild-one-engine-every-surface.md) (the rebuild), [ADR 0008](../adr/0008-token-custody-and-write-path.md) (token custody and the write path), [the rebuild plan](../rebuild-plan.md), [constitution v2](../constitution.md), [PRD v2](../PRD.md), the v1 texts in [docs/history/v1/](../history/v1/constitution.md)

## Context

On 2026-12-02 the maintainer asked for githubai to be rebuilt as "a cross platform/repo/ide/os tool that integrates github and AI across the SDLC", with "a vscode extension, web browser, and hostable backend/core installable on any OS or container", absorbing the bamr87 hub's Harness Console for the areas that apply to any repository or organization, and said to "ignore any existing constitutions if needed to optimize this rebuild". [ADR 0007](../adr/0007-rebuild-one-engine-every-surface.md) records the decision and the dependency check behind it: nobody outside githubai uses its workflows, actions or config, and the relay was never deployed.

The v1 constitution cannot govern that product. Its § 1 missions describe an Actions-only framework; its § 2 states "Zero dependencies, no build step" without scope, although ADR 0004 and its test apply it only to the relay; its gates name no build, typecheck or browser test; and its invariants say nothing about a server that acts with people's tokens. The v1 PRD says "The product's UI is GitHub itself" and puts "a web UI beyond GitHub" out of scope. Amending them clause by clause would leave a document written for a different product, so the rebuild replaces both wholesale.

## Amendment

Replace `docs/constitution.md` with constitution v2 (the text in [docs/constitution.md](../constitution.md) as of this pull request), and move the v1 text unchanged, apart from its links, to [docs/history/v1/constitution.md](../history/v1/constitution.md). Constitution v2 has seven sections:

1. **Missions.** githubai integrates GitHub and AI across the software-delivery life cycle wherever a developer works: one open engine for core GitHub work for any account, organization or repository; AI across the SDLC with no hidden runtime; installable anywhere, required nowhere, trustworthy by construction.
2. **Invariants I1-I14,** each naming the check that enforces it: act as the person; preview, confirm, re-check, audit (the person's confirm enforced by the surfaces githubai ships rather than by the HTTP API, which applies for any caller holding a credential that could make the same write anyway, and an audit `via` the server derives from how the request authenticated); agents propose and humans apply (no shipped surface, MCP included, lets an agent apply); no credential or content at rest (no file githubai writes holds a credential); no model calls; untrusted content is data; lanes are reached by labels; one engine; any repository, any organization; installable anywhere, required nowhere; public API is add-don't-rename from 1.0.0; secrets are never printed, logged or committed; accessibility is a gate; releases are reproducible and reviewed.
3. **Authority and precedence,** unchanged in order: the constitution and its amendments, AGENTS.md, the PRD, the feature catalog, ADRs, then code. A departure from a fleet standard is recorded in `.github/sdlc.yml` `deviations:`.
4. **Roles.** The maintainer ratifies by merging; AI agents (Claude Code, the Grok bots, githubai's own lanes and any MCP client) propose and never merge, approve their own work or apply a plan; contributors open issues and pull requests.
5. **Change process,** adding two duties: a new store table, cookie or on-disk file updates `docs/DATA-HANDLING.md` and the custody test; a new GitHub permission or OAuth scope updates its manifest or scope set, its pinning test and the requirement that needs it.
6. **Quality gates,** adding the product's: `npm --prefix packages ci && npm --prefix packages run check` and `npm --prefix packages run e2e` beside pytest, the prose and docs-index gates, shellcheck and the governance lint.
7. **Amendments,** the same process as v1 § 8, numbering continuing from this record.

In the same pull request, and under the authority this record gives:

- `docs/PRD.md` is replaced by PRD v2 (FR1-FR51, NFR1-NFR20) and the v1 PRD moves to [docs/history/v1/PRD.md](../history/v1/PRD.md). Requirement ids restart; v1's MR1 and § 1 stories are retired and never reused.
- `docs/architecture.md` is rewritten and the v1 page moves to [docs/history/v1/architecture.md](../history/v1/architecture.md).
- Amendments 0001 and 0002 are marked `superseded by 0003`. 0002 was never ratified and is not marked accepted.
- `features/features.yml` re-traces GHAI-001 to GHAI-005 to FR30, GHAI-006 to FR46 and GHAI-008 to FR47, deprecates GHAI-007 (the v1 missions, MR1), and adds GHAI-009 to GHAI-013 for the P0 surfaces; the PRD's feature block is regenerated.

This record is the last act of the v1 process (v1 § 8): it is proposed here, and the maintainer's merge of this pull request ratifies it, after which its status becomes `ratified` with `Ratified by:` that pull request.

## Consequences

- Agents read constitution v2 before AGENTS.md, and judge every change against I1-I14; each invariant's named test is the reviewer's first check.
- The v1 relay rule "zero dependencies, no build step" no longer binds the repository. It still describes `app/relay/` while the relay is frozen (ADR 0004, superseded by ADR 0007, which ports and removes the relay in P4).
- The product now has a build. The committed `packages/package-lock.json` and the Node floor are recorded deviations from the fleet's standards in `.github/sdlc.yml` and AGENTS.md.
- The Actions lanes, the installer, the profiles and their public names are unchanged; their requirements move to FR30 and their invariants to I5, I6 and I7.
- Hub-side follow-ups (registry row, conformance acknowledgement of the deviations, the hub ADR on who owns the GitHub-generic console) are listed in [the rebuild plan](../rebuild-plan.md) § 8 and bind nothing here.
