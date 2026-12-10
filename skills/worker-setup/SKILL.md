---
name: worker-setup
description: End-to-end local AI worker setup assistant. Detects hardware (GPU/VRAM/RAM), downloads and hosts any local model via Ollama or llama.cpp, configures the local-worker MCP server, writes a human-editable worker.config.json, and automatically updates the companion worker-agent skill.
---

# Local Worker Setup Assistant (`worker-setup`)

Configure a **100% local, zero-API-key** coding worker backed by **Ollama** or **llama.cpp (`llama-server`)**, connect it to the `local-worker` MCP server, save all settings in a single editable config file, and update the companion `worker-agent` skill so the main frontier model can offload heavy tasks immediately.

## Non-Negotiable Rules

1. **100% Local Only:** Only configure local hosting (`ollama` or `llamacpp`). Never configure cloud APIs or ask for paid API keys.
2. **Require `worker-agent` First:** Always verify that the companion `worker-agent` skill exists before running setup. `worker-setup` must write the active worker details into `worker-agent/SKILL.md`.
3. **Never Re-Download Existing Models:** Always check already-downloaded Ollama models and local GGUF files before downloading anything.
4. **Never Break Existing Configs:** When editing an MCP config file, only add or update the `"local-worker"` entry. Never delete or modify other MCP servers.
5. **Full Transparency:** Always write all runtime settings into `~/.local-worker/worker.config.json` and show the user its exact path so they can manually inspect or edit any setting later.

---

## Step 1: Pre-Flight Check (`worker-agent` + Node.js + Bundled Server)

1. **Locate `worker-agent/SKILL.md`** by checking standard skill folders (check all that exist on this OS; keep track of every copy found so Step 6 updates all of them):
   - Antigravity: `~/.gemini/antigravity-cli/skills/worker-agent/SKILL.md` and `~/.agents/skills/worker-agent/SKILL.md`
   - Claude Code: `~/.claude/skills/worker-agent/SKILL.md`
   - Cursor: `~/.cursor/skills/worker-agent/SKILL.md`
   - Codex / OpenCode: `~/.codex/skills/worker-agent/SKILL.md` or `~/.config/opencode/skills/worker-agent/SKILL.md`
   - Workspace / repo relative: `./skills/worker-agent/SKILL.md` or `../worker-agent/SKILL.md` (relative to this `worker-setup` skill)
   - **If no `worker-agent/SKILL.md` is found:** STOP immediately. Tell the user that `worker-setup` requires the companion `worker-agent` skill and cannot complete setup without it. Show how to install both skills together:
     ```bash
     npx skills add bebuu-998/local-worker
     ```

2. **Check Node.js >= 20:**
   - Run `node -v`. If missing or `< 20`, stop and tell the user to install Node.js 20+ (LTS).

3. **Locate bundled `server.mjs`:**
   - Look for `server.mjs` in the `local-worker` repo root (`../../server.mjs` relative to `skills/worker-setup/SKILL.md`), or inside `skills/worker-setup/assets/server.mjs`, or already deployed at `~/.local-worker/server.mjs`.
   - If not found, report the exact missing file path and stop.

---

## Step 2: Inspect Hardware & Installed Local Runtimes

Run lightweight, read-only system commands for the current OS (Windows PowerShell, macOS, or Linux) to detect:

1. **GPU & VRAM:**
   - NVIDIA: `nvidia-smi --query-gpu=name,memory.total,memory.free --format=csv,noheader`
   - macOS Apple Silicon: `sysctl -n hw.memsize` + `system_profiler SPDisplaysDataType`
   - Windows fallback: `Get-CimInstance Win32_VideoController | Select-Object Name, AdapterRAM`
2. **System RAM & Free Disk Space** (ensure enough disk space for the model weights).
3. **Installed Runtimes & Running Services:**
   - Check `ollama --version`, `ollama list`, and test `http://127.0.0.1:11434/api/tags`.
   - Check `llama-server --version` (or `where llama-server` / `which llama-server`) and test `http://127.0.0.1:8080/health`.
   - Check `~/.local-worker/models/` (or user-provided path) for existing `.gguf` files.

Summarize what you detected in 2–3 short lines before asking the user anything.

---

## Step 3: Choose Model & Optimal Configuration

Ask the user **only** what they haven't already specified:
- **Which local model** do they want to host as their worker? (If they don't know, recommend the best tool-calling coding model that fits their hardware from the guide below.)
- **Any preferences?** (Ollama vs `llama.cpp`, custom port, quant, or context size — if none, auto-select the best setup for their hardware.)

### Hardware-to-Configuration Guide (Auto-Selection Defaults)

| Detected Hardware | Recommended Coding Worker Models | Recommended Runtime & Settings |
| --- | --- | --- |
| **8–12 GB VRAM** (or 16 GB Apple Silicon) | `qwen3:8b`, `qwen2.5-coder:7b` | **Ollama** (easiest) — `Q4_K_M`, `contextLength: 16384–32768`, `timeoutMs: 300000` |
| **16 GB VRAM** (or 24–32 GB Apple Silicon) | `qwen3:14b`, `qwen2.5-coder:14b`, or MoE `qwen3.5:35b-a3b` / `qwen3:30b-a3b` | **Ollama** for 14B (`contextLength: 32768`); or **llama.cpp** for 35B MoE with `-fa on -ctk q8_0 -ctv q8_0 -ot ".ffn_.*_exps.=CPU"` (needs 32 GB+ RAM) |
| **24 GB+ VRAM** (or 32–64 GB Apple Silicon) | `qwen3.5:35b-a3b`, `qwen3:30b-a3b`, `qwen3:32b` | **Ollama** or **llama.cpp** (`-ngl 99 --jinja -fa on -ctk q8_0 -ctv q8_0`, `contextLength: 32768–65536`) |
| **CPU-Only (16–32 GB RAM)** | `qwen2.5-coder:7b`, `qwen3:8b`, or small MoE `Q4_K_M` | **Ollama** or **llama.cpp** (`-ngl 0`, `contextLength: 16384`, `timeoutMs: 600000`); warn user inference will be slower |

### Runtime Selection Rules
- Choose **Ollama** by default when the user has no preference and the model fits cleanly in VRAM/Unified Memory (simplest management and model pulls).
- Choose **llama.cpp (`llama-server`)** when the user specifically asks for `llama.cpp`/GGUF, provides a HuggingFace GGUF repo/file, wants maximum speed/VRAM control, or needs MoE partial CPU offload (`-ot ".ffn_.*_exps.=CPU"`).
- If the chosen runtime is not installed:
  - Offer to install it (e.g., `winget install Ollama.Ollama` / `brew install ollama` / `winget install ggml.llamacpp` / `brew install llama.cpp`) or guide the user to install it and resume once available.

---

## Step 4: Download (Only If Missing) & Start Local Hosting

### Path A: Ollama (`backend: "ollama"`)
1. Check `ollama list` for the chosen model tag.
   - **Already downloaded:** Skip download.
   - **Not downloaded:** Tell the user the approximate download size and run `ollama pull <model_tag>`.
2. Ensure Ollama is serving on `http://127.0.0.1:11434`:
   - Test `GET http://127.0.0.1:11434/api/tags`.
   - If not running, start `ollama serve` in the background and wait until `/api/tags` responds with HTTP 200 and includes the chosen model.
3. Context window protection:
   - `local-worker`'s `server.mjs` sends `options.num_ctx` and `keep_alive` natively via Ollama's `/api/chat` so the model does NOT silently truncate to 4K tokens.

### Path B: llama.cpp (`backend: "llamacpp"`)
1. Check if the target `.gguf` file already exists in `~/.local-worker/models/` or a user-specified path.
   - **Already exists:** Use it directly.
   - **Not present:** Inform the user of the download size and download the chosen GGUF (`Q4_K_M` recommended) into `~/.local-worker/models/` (using `llama-server -hf <repo>:<quant>` or `huggingface-cli` / direct download).
2. Start `llama-server` on `http://127.0.0.1:8080` (or user-chosen port) with **mandatory agentic flags**:
   ```text
   llama-server -m "<path-to-model.gguf>" --host 127.0.0.1 --port 8080 -c <contextLength> -ngl <gpu_layers> --jinja -fa on -ctk q8_0 -ctv q8_0 --temp 0.2
   ```
   - `--jinja` is **mandatory** so `llama-server` parses OpenAI-style `tools` / `tool_calls` reliably.
   - Add `-ot ".ffn_.*_exps.=CPU"` if doing partial MoE CPU offload on 8–16 GB GPUs with 32 GB+ RAM.
   - Add `--reasoning-format deepseek` for Qwen3 / Qwen3.5 / DeepSeek thinking models if supported by the installed `llama-server` build.
3. Poll `GET http://127.0.0.1:<port>/health` until it returns HTTP 200 (`{"status":"ok"}`).
4. Save a convenient launcher script (`~/.local-worker/start-model.ps1` on Windows, `~/.local-worker/start-model.sh` on macOS/Linux) so the user can restart `llama-server` in one command after a reboot.

---

## Step 5: Deploy MCP Server & Write `worker.config.json`

1. **Create `~/.local-worker/`** and copy the bundled `server.mjs` to `~/.local-worker/server.mjs` so the MCP server has a permanent, stable path.
2. **Write `~/.local-worker/worker.config.json`** with the exact active setup:
   ```json
   {
     "backend": "ollama",
     "baseUrl": "http://127.0.0.1:11434",
     "model": "<selected-model>",
     "contextLength": 32768,
     "keepAlive": "15m",
     "temperature": 0.2,
     "maxTokens": 16384,
     "timeoutMs": 300000,
     "maxSteps": 16,
     "reasoning": true,
     "modelLaunchCommand": "<exact llama-server command if llamacpp, else empty>",
     "notes": "You can manually edit any value in this file. local-worker reads it automatically on each call."
   }
   ```
   - For `llamacpp`, set `"backend": "llamacpp"` and `"baseUrl": "http://127.0.0.1:8080"`.
3. **Register `"local-worker"` in the user's MCP config** (detect the active client; preserve all existing servers):
   - **Antigravity:** `~/.gemini/config/mcp_config.json` → add `"local-worker"` under `"mcpServers"`:
     ```json
     "local-worker": {
       "command": "node",
       "args": ["<absolute-path-to-home>/.local-worker/server.mjs"]
     }
     ```
     *(Use full path to `node.exe` on Windows if `node` isn't guaranteed in GUI PATH, e.g., `C:\\Program Files\\nodejs\\node.exe`.)*
   - **Claude Code:** Run `claude mcp add --scope user local-worker -- node "<home>/.local-worker/server.mjs"` (or update `~/.claude.json`).
   - **Cursor:** Update `~/.cursor/mcp.json`.
   - **Other MCP clients:** Show or update the client's `mcpServers` JSON entry with the exact `command` and `args`.

---

## Step 6: Auto-Update `worker-agent/SKILL.md`

Update **every** `worker-agent/SKILL.md` file located in Step 1.
Replace **ONLY** the content between `<!-- WORKER_CONFIG_START -->` and `<!-- WORKER_CONFIG_END -->` (do not alter any other instructions in `worker-agent/SKILL.md`):

```markdown
<!-- WORKER_CONFIG_START -->
- **Status:** READY
- **MCP Server:** `local-worker`
- **Tools:** `worker_agent`, `worker_ask`, `worker_health`
- **Backend:** `<ollama | llamacpp>`
- **Model:** `<model-name>`
- **Local Endpoint:** `<http://127.0.0.1:11434 | http://127.0.0.1:8080>`
- **Context Window:** `<contextLength>` tokens
- **Config File (Manual Edit):** `<absolute path to ~/.local-worker/worker.config.json>`
- **Model Start Script:** `<absolute path to start-model script, or "Managed by Ollama">`
- **Updated At:** `<YYYY-MM-DD>`
<!-- WORKER_CONFIG_END -->
```

If the markers are missing in `worker-agent/SKILL.md`, append the block cleanly at the top under an `## Active Worker Configuration` heading.

---

## Step 7: Verify & Hand Off to User

1. **Run the built-in health check** (zero tokens):
   ```text
   node "<home>/.local-worker/server.mjs" --health
   ```
   Confirm `status: "ready"`, reachable local endpoint, and model availability. If it fails, diagnose and fix (up to 2 attempts) before reporting.
2. **Give the user a concise, plain-English handoff summary** containing:
   - **Status:** Ready (with active model, backend, local URL, context window)
   - **Manual Config File:** Exact clickable/copyable path to `~/.local-worker/worker.config.json` (remind them they can edit model, context size, temperature, or timeout there anytime)
   - **Updated Files:** MCP config file path + updated `worker-agent/SKILL.md` path (+ `start-model` script path if `llama.cpp`)
   - **One-time Reload Note:** If `"local-worker"` was just added to MCP config for the first time, tell the user to restart/reload their AI client once so the `worker_agent`, `worker_ask`, and `worker_health` tools load, then invoke `/worker-agent`.
   - **Switching Models Later:** Remind them they can run `/worker-setup` again anytime to switch to a different local model or runtime.
