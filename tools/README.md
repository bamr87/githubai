# githubai tools

> Operator scripts for this repository: the documentation generators, the vendored prose gate, and the two tools that keep the product's ports honest against the bamr87 hub. Nothing here ships to users.

| Where | What |
| --- | --- |
| [`docs_index.py`](docs_index.py) | Generates the docs index span in `docs/README.md` from each document's summary line (`--write`, `--check`); vendored byte-identical from the hub |
| [`gen_reference.py`](gen_reference.py) | Generates `docs/reference/` (the workflow contract and the label taxonomy) from the workflow files and `profiles/_base.yml` (`--check` to verify) |
| [`unwrap-prose.py`](unwrap-prose.py) | unwrap-prose.py — join soft-wrapped prose lines so each paragraph is one line; vendored from the hub |
| [`gen_hub_parity.py`](gen_hub_parity.py) | Read-only: runs the hub's PR-row functions over the inputs of the hub's own tests in a checkout given by `--hub`, and writes the engine's parity fixtures to `packages/engine/test/fixtures/hub-parity/` with the hub commit in `SOURCE.json` |
| [`hub_drift.py`](hub_drift.py) | Read-only: for every source in `packages/PORTED.yml`, lists the hub (or fleet repository) commits that touched it since the port (`--hub PATH`, `--json`, `--only PREFIX`, `--fail`) |
