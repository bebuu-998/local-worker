---
name: worker-agent
description: Delegate heavy coding, multi-file edits, 3D/web/app generation, refactoring, and test execution to your locally hosted AI worker via the local-worker MCP server (worker_agent, worker_ask, worker_health) so your main frontier model preserves quota and context. Companion to worker-setup.
---

# Local Worker Orchestration (`worker-agent`)

Use your locally hosted model through the **`local-worker` MCP server** (`worker_agent`, `worker_ask`, `worker_health`) as an autonomous coding sub-agent. You (the frontier model) plan, specify, and verify; the local worker writes/edits files and runs builds/tests directly on disk — keeping your context small and preserving frontier model quota.

> **Companion Skill:** This skill works together with **`worker-setup`**. `worker-setup` installs/hosts the local model (Ollama or `llama.cpp`), writes `worker.config.json`, registers the `local-worker` MCP server, and updates the active configuration block below automatically.

## Active Worker Configuration

<!-- WORKER_CONFIG_START -->
- **Status:** NOT_CONFIGURED
- **MCP Server:** `local-worker`
- **Tools:** `worker_agent`, `worker_ask`, `worker_health`
- **Backend:** `none`
- **Model:** `none`
- **Local Endpoint:** `none`
- **Context Window:** `none`
- **Config File (Manual Edit):** `~/.local-worker/worker.config.json`
- **Model Start Script:** `none`
- **Updated At:** `never`
<!-- WORKER_CONFIG_END -->

---

## Gate Check (Before Delegating)

1. **If `Status` above is `NOT_CONFIGURED`:**
   - Stop and tell the user to run **`/worker-setup`** first so the local model, MCP server, and configuration block are initialized.
2. **If `local-worker` MCP tools (`worker_agent`, `worker_ask`, `worker_health`) are unavailable in this session:**
   - If `Status` is `READY`, tell the user to restart/reload their AI client once so the newly registered `local-worker` MCP tools load.
   - Otherwise, direct them to run `/worker-setup`.

---

## Orchestration Workflow (Frontier = Architect, Local Worker = Builder)

### 1. Plan Tightly (Frontier Model)
- Inspect only the minimum files/interfaces needed to understand the project structure, existing APIs, and exact requirements.
- Break very large projects into clean, focused milestones (e.g., core module/scene first, then UI/controls, then polish/tests) so the local model works cleanly within its context window.
- Never write large code files yourself when `worker_agent` can generate them on disk.

### 2. Delegate Execution (`worker_agent`)
Call the MCP tool **`worker_agent`** on server **`local-worker`** with full control parameters:

- **`task`** *(required)*: Concrete, unambiguous specification — exact target file paths, required exports/APIs, design/architecture constraints, edge cases, and the verification command the worker should run before finishing.
- **`workspace_dir`** *(required)*: Exact absolute path to the project root (the worker is sandboxed inside this directory).
- **`context_files`** *(recommended)*: Relative paths of existing files the worker MUST read first (prevents hallucinated imports/types). Keep this list targeted so it fits comfortably inside the local model's `Context Window`.
- **`allow_shell`** *(default `true`)*: `true` when the worker should run syntax checks, builds, linters, or tests; `false` for pure read/write tasks.
- **`max_steps`** *(default `16`, max `32`)*: Use `8–12` for small focused edits, `16–24` for multi-file features, up to `32` for complex build-and-fix loops.
- **`reasoning`** *(optional boolean)*: `true` for algorithms, 3D math/shaders, architecture, or debugging; `false` for fast boilerplate, styling, or simple refactors (significantly faster on local GPUs).
- **`temperature`** *(optional number, default from `worker.config.json`, typically `0.2`)*: Lower (`0.1–0.2`) for strict code edits, slightly higher (`0.4–0.6`) for creative/visual generation.

**What `worker_agent` returns:**
The worker autonomously calls its own workspace tools (`read_file`, `write_file`, `edit_file`, `delete_file`, `list_dir`, `search_files`, `run_command`), writes directly to disk, and returns only a compact JSON summary (`summary`, `files_changed`, `commands_run`, `steps_used`, `model_used`, `backend`, `usage`, `tokens_per_sec`).

### 3. Verify & Iterate (Frontier Model)
- **Do NOT read back entire generated files** into your context unless something fails (this is what saves frontier tokens/quota).
- Run a targeted verification step (build, test suite, syntax check, or live preview/browser check).
- **On failure:**
  - **Tiny 1–3 line fix:** Fix directly yourself to avoid an extra local inference round-trip.
  - **Larger bug or missing feature:** Call `worker_agent` again with the **exact error output**, the failing file path in `context_files`, and a crisp fix specification.

### 4. Fast Single-Turn Queries (`worker_ask`)
Use **`worker_ask`** on server **`local-worker`** when you want cheap/local analysis without disk edits:
- Summarizing large logs or unfamiliar files (`context_files` supported)
- Generating standalone snippets, test fixtures, or draft code reviews
- Brainstorming variations before delegating full implementation

### 5. Health Check & Recovery (`worker_health`)
Call **`worker_health`** (zero tokens) whenever a call fails, times out, or returns a connection error:
- Verifies `worker.config.json`, active `backend` (`ollama` / `llamacpp`), local endpoint reachability, and model availability.
- **If local endpoint is unreachable:**
  - **Ollama:** Start Ollama (`ollama serve`) and verify the configured model is pulled.
  - **llama.cpp:** Run the `Model Start Script` listed in Active Worker Configuration above (or the `modelLaunchCommand` inside `worker.config.json`).
- **If the user wants to tweak settings or switch models:**
  - Quick tuning (temperature, timeout, context length, reasoning): edit the `Config File (Manual Edit)` path listed above — `local-worker` reloads `worker.config.json` automatically on every call.
  - Switching local models or runtimes (Ollama ↔ `llama.cpp`): run **`/worker-setup`**.

---

## Prompting Rules for High-Quality Local Worker Output

1. **Be explicit about file paths and contracts:** Name exact files, function signatures, libraries/CDN versions, and expected behavior — never send vague one-liners.
2. **Preload only relevant files:** Avoid putting huge lockfiles, `dist/` builds, or unrelated directories in `context_files`.
3. **Require self-verification:** End `task` with a clear check (e.g., *"Run `node --check app.js`"*, *"Run `npm run build` and fix any TypeScript errors before returning"*).
4. **Stay modular:** For complex builds (like interactive 3D scenes, full web apps, or multi-module services), split into 2–3 clean `worker_agent` calls rather than one giant monolithic call.
