<h1 align="center">Ddo-Code-Flow</h1>

<p align="center">
  <img src="header.svg" alt="Ddo-Code-Flow — an explicitly-invoked, stage-gated task execution skill" width="100%" />
</p>

<p align="center">
  <a href="../LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A518-blue" alt="Node ≥ 18">
  <img src="https://img.shields.io/badge/dependencies-0-brightgreen" alt="Zero dependencies">
</p>

<p align="center"><a href="../README.md">简体中文</a> · English</p>

> **Ddo-Code-Flow** is an **explicitly-invoked, stage-gated task execution skill + zero-dependency deterministic workflow kernel** (*lightweight kernel · composable atom tasks · open ecosystem*): tasks run through a chosen workflow, deliverables are validated against contracts, human review gates pause for your decisions, and full state persists with native worktree isolation and resume support.
>
> Want a visual tour first? Open the **[project intro page](https://ddoai.cn)** (Chinese, source at [docs/index.html](index.html)) — interactive workflow pruning, three-layer architecture diagram, and a live terminal SOP walkthrough.

---

## Why Ddo-Code-Flow

Handing development tasks directly to an AI often leads to unaligned requirements, unreviewed designs, bloated context windows, mixed redo outputs, and lost progress across interruptions. Ddo-Code-Flow does not write code in the agent's stead — it enforces a clear three-party boundary:

- **CLI kernel**: assembles phase-scoped instructions progressively, validates artifact contracts, manages `.state.json`, and handles native worktrees;
- **Host agent**: performs research, writing, coding, and self-checks, validates outputs, and presents gate payloads;
- **User**: invokes explicitly, confirms startup config, and decides at human review gates.

Core mechanisms:
- **Human confirmation gates**: pauses at key checkpoints with full presentation and decision trails — never advances without approval;
- **Progressive phase assembly**: loads only the instruction, context, and output contract needed for the current step;
- **Layered validation & clean rollback**: hard checks block missing files, path escapes, or broken contracts while heuristic hints stay non-blocking; rolled-back outputs archive cleanly into `_del/`;
- **Resumable state & native worktrees**: `.state.json` persists progress for `resume`, with built-in single-branch, release-baseline, and multi-repo worktree isolation.

## Installation & Quick Start

**Prerequisites**: any AI coding agent capable of loading skill instructions and running commands (Claude Code, Codex, OpenCode, Pi, Antigravity, etc.) + Node.js ≥ 18 (zero runtime dependencies; no `npm install` needed).

```bash
# Clone into your host's skills directory (Claude Code example; follow your host's convention)
git clone https://github.com/Djhhhhhh/Ddo-Code-Flow.git ~/.claude/skills/ddo-code-flow
```

**Explicit invocation example** (never auto-triggers in ordinary chat; once explicitly invoked, every task enters the flow):

```text
you     /ddo-code-flow
agent   Resume an existing run, or start a new one?
you     New run
agent   (asks for goal, worktree mode, workflow, run type, and storage home)
you     Fix empty-input edge case in export · basic · fix · worktree: single
agent   (creates isolated worktree, freezes requirement, drafts spec, presents gate)
you     Approve
agent   (proceeds through plan, coding, and reporting, then archives and cleans up worktree)
```

You can also pass a description directly (`/ddo-code-flow fix empty-input edge case in export`) to start a new run without the resume prompt while still confirming startup options.

## Workflows & Extensions

Four **built-in workflows** (assembled from **14 core atom tasks**, with `when`-based optional stage pruning at startup):

- **`basic`** (software dev chain): `requirement → spec → [optional research] → plan → coding → [optional review] → reporting → [optional git-delivery]`
- **`general`** (non-code delivery chain): `requirement → [optional research / plan] → working → reporting` (docs, research, audits, configs)
- **`test`** (layered testing chain): `test-scope → test-design → [unit / api / e2e in parallel] → reporting` (standalone or nested under `coding` via subflow)
- **`delivery`** (Git delivery shortcut): `git-delivery` (push, PR/MR honoring repo templates, and optional worktree cleanup)

**Extensibility**: keep `skillRoot` read-only — mount incubating or domain packs via `pack install` (e.g. `packs/tasking/` for vertical-slice task decomposition, `packs/adopt/` for external project/Skill quick adoption, `packs/media/` for multi-platform content production), add personal presets/tasks under `~/.ddo/{workflows,atom-tasks}` (fail-fast on name collision), and store startup defaults in `~/.ddo/preferences.json`.

## Architecture

<p align="center">
  <img src="architecture.png" alt="Execution architecture of one run" width="880" />
</p>

Three boundaries: **Definition & Extension layer** (`SKILL.md` / modular CLI / 4 workflows / 14 core tasks / `packs/` & `~/.ddo/`) → **Runtime** (`.state.json` schema v2 driving the ①–⑧ loop, native worktrees, and review gates) → **Artifacts & Read-Only Observability** (`.ddo/runs/` clean final deliverables, `~/.ddo/history/` ZIP archives, and `plugins/` unidirectional read-only views). Interactive version on the [project intro page](https://ddoai.cn).

## Command reference

Day-to-day execution is driven by [SKILL.md](../SKILL.md); use the quick reference below for debugging and maintenance (run `node "<skillRoot>/tools/cli.js" --help` for full flags).

<details>
<summary>Expand full CLI command table (23 commands)</summary>

| Command | Purpose |
|---|---|
| `guide` | Running-run list, full startup questions, options, and parameter mapping |
| `run start` | Creates state from a preset and registers the run; supports native `--worktree`, `--ephemeral`, and `--overlay-tasks-dir` |
| `exec` | Returns the assembled instruction for the current phase (plain text, progressive) |
| `validate` | Runs hard contract checks and non-blocking heuristic hints on declared outputs |
| `next` | Advances all current positions and activates DAG successors |
| `stage splice` | Dynamically splices draft Pack workflow stages between main-flow anchors (auto-unsplices on anchor rollback) |
| `subflow start` / `subflow close` | Creates / closes nested subflows (up to 3 levels deep) |
| `gate present` / `gate interact` / `gate auto` | Presents review options / records in-phase interactions / policy-driven automatic gate resolution |
| `rollback` | Resets a stage and archives invalidated outputs into `_del/rollback-<n>/` |
| `run finish` | Ends the run, ZIP-archives it, and removes it from the index; supports `--cleanup-worktree` |
| `status` / `resume` | Shows current position and available commands / resumes an interrupted run |
| `list tasks` / `list workflows` | Lists atom tasks with phases / workflow presets with stage chains |
| `deps check` | Enumerates task dependencies and probes local support |
| `pack list` / `pack install` / `pack remove` | Manages local Workflow Packs under `~/.ddo/packs/` |
| `doctor` | Read-only environment diagnostics (Node/Git, DDO_HOME, stale index, conflicts, host skills) |
| `gc` | Safe garbage collection (`--dry-run` preview by default; `--apply` removes stale residue) |

</details>

Command stdout is JSON (`exec` outputs plain text); exit codes: `0` success, `1` failure or interception, `2` usage error.

## Further Reading & Development

| Document | Scope |
|---|---|
| [SKILL.md](../SKILL.md) | Agent execution entry: invocation contract, startup branching, execution loop, and guardrails |
| [AGENTS.md](../AGENTS.md) | Repository map, capability tier governance, and architecture invariants |
| [tools/STATE-SPEC.md](../tools/STATE-SPEC.md) | `.state.json` schema v2, `.usage.jsonl`, and write-whitelist specification |
| [docs/WORKFLOW-PACK-SPEC.md](WORKFLOW-PACK-SPEC.md) | Workflow Pack packaging, validation, and distribution spec |
| [plugins/README.md](../plugins/README.md) | Read-only observer plugin layer (`plugins/core` single source + `plugins/vscode` adapter) |
| [docs/CHANGELOG.md](CHANGELOG.md) | Release and milestone changelog |
| [eval/showcases/](../eval/showcases/) | Archived dogfooding showcases and verification records |

**Local development & verification** (sandboxed, zero repo pollution):

```bash
git clone https://github.com/Djhhhhhh/Ddo-Code-Flow.git
cd Ddo-Code-Flow
npm run test:all
```

Issues and PRs are welcome via `.github/` templates; changes to CLI commands or flow semantics should update docs together and pass `npm run test:all`.

## License

[MIT](../LICENSE) © 2026 Djhhhhhh
