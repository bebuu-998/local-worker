# local-worker

Offload heavy coding, file generation, 3D/web builds, and refactoring to a **100% local AI model** (Ollama or `llama.cpp`) so your main frontier model stays fast and **preserves your usage limits & quota**.

Zero cloud APIs. Zero API keys. Zero npm dependencies. Works across **all AI coding harnesses**.

---

## Why This Exists

Frontier models (Claude, Gemini, GPT) are great at planning, architecture, and reviewing code — but burning their quota on writing hundreds of lines of boilerplate, 3D scenes, or multi-file refactors drains your usage limit fast.

**`local-worker`** splits the job cleanly:
- **Your main frontier model** acts as the **Architect** (plans, specs, verifies).
- **Your local model** acts as the **Worker Sub-Agent** (reads, writes, edits files, and runs builds/tests on disk via MCP, returning only a short summary).

---

## How the Two Skills Work Together

This repo ships **two companion skills** and **one zero-dependency local MCP server** (`server.mjs`):

| Skill | Role (In Simple Words) |
| --- | --- |
| **`worker-setup`** | **The Auto-Setup Assistant.** You tell it which local model you want (or let it pick the best one for your PC). It checks your GPU/RAM, downloads the model if needed, hosts it locally on Ollama or `llama.cpp`, sets up the MCP server, writes a clean `worker.config.json`, and **automatically updates `worker-agent`** with the live setup. |
| **`worker-agent`** | **The Daily Coding Orchestrator.** Lightweight and clutter-free. It reads the active setup written by `worker-setup` and delegates heavy coding, edits, and test runs to your local worker via MCP so your main model uses minimal tokens. |

> **`worker-setup` requires `worker-agent`.** Both skills are installed together so `worker-setup` can configure the MCP server and wire the active model directly into `worker-agent`.

---

## Minimal Architecture Diagram

```mermaid
flowchart LR
    U(["You"]) -->|1. Pick local model| S["worker-setup skill"]
    S -->|Checks GPU/RAM & hosts model| L["Local Model<br/>(Ollama / llama.cpp)"]
    S -->|Writes editable config| C["worker.config.json"]
    S -->|Auto-updates active model| A["worker-agent skill"]

    U -->|2. Ask to build / code| F["Main Frontier Model<br/>(Plans & Verifies)"]
    F -.->|Follows| A
    F -->|Delegates heavy task| M["local-worker MCP<br/>(server.mjs)"]
    M <-->|Reads/Writes Disk + Runs Tests| L
    M -->|Returns short summary only| F
```

---

## Installation

### Prerequisites
- **Node.js 20+** (`node -v`)
- **Ollama** or **`llama.cpp` (`llama-server`)** — if you don't have one yet, `worker-setup` will help you install it.

### Install Both Skills (Recommended — One Command)

```bash
npx skills add bebuu-998/local-worker
```

This installs **both `worker-setup` and `worker-agent`** (including the bundled `server.mjs` MCP server) into your AI harness automatically.

### Or Install Manually (Git Clone)

```bash
git clone https://github.com/bebuu-998/local-worker.git
```

Then copy `skills/worker-setup` and `skills/worker-agent` into your harness's skills directory (for example `~/.agents/skills/`, `~/.claude/skills/`, `~/.gemini/antigravity-cli/skills/`, `~/.cursor/skills/`, or `~/.codex/skills/`).

---

## Works With All Harnesses

Because `local-worker` uses the open **Agent Skills** format and standard **MCP stdio (JSON-RPC 2.0)** with zero dependencies, it works out of the box with:

- **Antigravity (CLI & IDE)**
- **Claude Code**
- **Codex CLI**
- **Cursor**
- **Windsurf**
- **OpenCode**
- **Cline / Roo Code**
- Any other coding agent that supports Skills + MCP servers

---

## Quick Start (3 Steps)

### 1. Run `worker-setup`
In your AI coding agent, invoke `/worker-setup` (or just say: *"Run worker-setup with Qwen 3.5 35B-A3B"* or *"Run worker-setup and pick the best local model for my PC"*).

The agent will automatically:
1. Verify `worker-agent` is installed.
2. Check your GPU, VRAM, RAM, and installed runtimes (Ollama / `llama.cpp`).
3. Download the model (skipped if already downloaded) and host it locally.
4. Deploy `~/.local-worker/server.mjs` and write `~/.local-worker/worker.config.json`.
5. Register `local-worker` in your MCP config (without touching your existing MCP servers).
6. Auto-update `worker-agent/SKILL.md` with your active model and run a health check.

### 2. Reload Once (First-Time Setup Only)
If this is your first time registering the `local-worker` MCP server, **restart or reload your AI harness once** so the `worker_agent`, `worker_ask`, and `worker_health` tools load.

### 3. Build With `worker-agent`
Invoke `/worker-agent` (or ask your agent to use the local worker) for heavy coding, 3D scenes, web apps, refactoring, or test suites. Your main model plans and verifies while your local model does the heavy lifting for free.

---

## Editable Configuration (`worker.config.json`)

Everything lives in one simple file at **`~/.local-worker/worker.config.json`** (shown to you at the end of setup):

```json
{
  "backend": "ollama",
  "baseUrl": "http://127.0.0.1:11434",
  "model": "qwen3.5:35b-a3b",
  "contextLength": 32768,
  "keepAlive": "15m",
  "temperature": 0.2,
  "maxTokens": 16384,
  "timeoutMs": 300000,
  "maxSteps": 16,
  "reasoning": true,
  "modelLaunchCommand": "",
  "notes": "Edit any field manually and save. local-worker reloads this file automatically on every call."
}
```

- **Want to tweak temperature, timeout, context length, or reasoning?** Edit `worker.config.json` directly — `local-worker` reloads it automatically on the next call.
- **Want to switch models or move between Ollama and `llama.cpp`?** Just run `/worker-setup` again.

---

## Supported Local Runtimes

### Ollama (Simplest)
- Uses Ollama's native `/api/chat` endpoint so **`num_ctx` (context window)** and **`keep_alive`** are always respected (no silent 4K context truncation).
- Default port: `http://127.0.0.1:11434`.

### `llama.cpp` / `llama-server` (Max Speed & VRAM Control)
- Uses OpenAI-compatible `/v1/chat/completions` with `--jinja` tool calling, Flash Attention (`-fa on`), KV cache quantization (`-ctk q8_0 -ctv q8_0`), and optional MoE CPU offload (`-ot ".ffn_.*_exps.=CPU"`) for 8–16 GB GPUs.
- Default port: `http://127.0.0.1:8080`.
- `worker-setup` also saves a one-click start script (`~/.local-worker/start-model.ps1` / `.sh`) for easy restarts after reboot.

---

## Quick Hardware Guide

| Your Hardware | Suggested Local Worker Models | Runtime |
| --- | --- | --- |
| **8–12 GB VRAM** / 16 GB Apple Silicon | `qwen3:8b`, `qwen2.5-coder:7b` | Ollama |
| **16 GB VRAM** / 24–32 GB Apple Silicon | `qwen3:14b`, `qwen2.5-coder:14b`, or 35B MoE (`llama.cpp` CPU expert offload) | Ollama or `llama.cpp` |
| **24 GB+ VRAM** / 32–64 GB Apple Silicon | `qwen3.5:35b-a3b`, `qwen3:30b-a3b`, `qwen3:32b` | Ollama or `llama.cpp` |
| **CPU-Only** (16–32 GB RAM) | `qwen2.5-coder:7b`, `qwen3:8b` | Ollama or `llama.cpp` |

---

## MCP Tools Exposed

| Tool | Purpose |
| --- | --- |
| `worker_agent` | Autonomous multi-step sub-agent with 7 sandboxed workspace tools (`read_file`, `write_file`, `edit_file`, `delete_file`, `list_dir`, `search_files`, `run_command`). |
| `worker_ask` | Fast single-turn local query without file writes (summaries, reviews, snippets). |
| `worker_health` | Zero-token health check for `worker.config.json`, local server reachability, and model status. |

---

## Repository Structure

```text
local-worker/
├── README.md
├── LICENSE
├── package.json
├── server.mjs                        # Zero-dependency local MCP server (Ollama + llama.cpp)
├── worker.config.example.json        # Example human-editable config
└── skills/
    ├── worker-setup/
    │   ├── SKILL.md                  # Auto-setup & model-switching assistant
    │   └── assets/
    │       └── server.mjs            # Bundled MCP server copy for `npx skills add`
    └── worker-agent/
        └── SKILL.md                  # Lean daily orchestration skill (auto-updated by worker-setup)
```

---

## License

MIT
