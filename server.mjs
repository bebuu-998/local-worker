#!/usr/bin/env node
/**
 * local-worker MCP Server (Zero-dependency Node.js >= 20)
 * 100% Local-only autonomous coding sub-agent backed by Ollama or llama.cpp (llama-server).
 * Reads live configuration from worker.config.json (auto-reloaded on each call) with env overrides.
 */

import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER_NAME = "local-worker";
const SERVER_VERSION = "1.0.0";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_HOME_CONFIG = path.join(os.homedir(), ".local-worker", "worker.config.json");
const LOCAL_CONFIG = path.join(__dirname, "worker.config.json");

/* ============================================================================
   CONFIGURATION LOADER (Auto-reloads worker.config.json on every call)
   ============================================================================ */

function resolveConfigPath() {
  if (process.env.LOCAL_WORKER_CONFIG && process.env.LOCAL_WORKER_CONFIG.trim()) {
    return path.resolve(process.env.LOCAL_WORKER_CONFIG.trim());
  }
  if (fs.existsSync(LOCAL_CONFIG)) return LOCAL_CONFIG;
  if (fs.existsSync(DEFAULT_HOME_CONFIG)) return DEFAULT_HOME_CONFIG;
  return LOCAL_CONFIG;
}

function parseBoolEnv(val) {
  if (val === undefined || val === null || val === "") return undefined;
  const s = String(val).trim().toLowerCase();
  if (s === "true" || s === "1" || s === "yes") return true;
  if (s === "false" || s === "0" || s === "no") return false;
  return undefined;
}

function loadConfig() {
  const configPath = resolveConfigPath();
  let fileCfg = {};
  let configExists = false;
  let configError = null;

  if (fs.existsSync(configPath)) {
    configExists = true;
    try {
      const raw = fs.readFileSync(configPath, "utf8");
      fileCfg = JSON.parse(raw);
    } catch (err) {
      configError = `Invalid JSON in ${configPath}: ${err.message}`;
    }
  }

  const rawBackend = String(process.env.LOCAL_WORKER_BACKEND || fileCfg.backend || "ollama")
    .trim()
    .toLowerCase();
  const backend = rawBackend === "llama.cpp" || rawBackend === "llama-server" ? "llamacpp" : rawBackend;

  const defaultBaseUrl = backend === "llamacpp" ? "http://127.0.0.1:8080" : "http://127.0.0.1:11434";
  const baseUrl = String(process.env.LOCAL_WORKER_BASE_URL || fileCfg.baseUrl || defaultBaseUrl)
    .trim()
    .replace(/\/+$/, "");

  const model = String(process.env.LOCAL_WORKER_MODEL || fileCfg.model || (backend === "llamacpp" ? "local" : "")).trim();
  const contextLength = Math.max(4096, Number(process.env.LOCAL_WORKER_CONTEXT_LENGTH || fileCfg.contextLength || 32768));
  const keepAlive = String(process.env.LOCAL_WORKER_KEEP_ALIVE || fileCfg.keepAlive || "15m").trim();
  const temperature = Number(process.env.LOCAL_WORKER_TEMPERATURE ?? fileCfg.temperature ?? 0.2);
  const maxTokens = Math.max(512, Number(process.env.LOCAL_WORKER_MAX_TOKENS || fileCfg.maxTokens || 16384));
  const timeoutMs = Math.max(15000, Number(process.env.LOCAL_WORKER_TIMEOUT_MS || fileCfg.timeoutMs || 300000));
  const maxSteps = Math.max(1, Math.min(32, Number(process.env.LOCAL_WORKER_MAX_STEPS || fileCfg.maxSteps || 16)));
  const envReasoning = parseBoolEnv(process.env.LOCAL_WORKER_REASONING);
  const reasoning = envReasoning !== undefined ? envReasoning : fileCfg.reasoning !== false;
  const apiKey = String(process.env.LOCAL_WORKER_API_KEY || fileCfg.apiKey || "").trim();
  const modelLaunchCommand = String(fileCfg.modelLaunchCommand || "").trim();

  return {
    configPath,
    configExists,
    configError,
    backend,
    baseUrl,
    model,
    contextLength,
    keepAlive,
    temperature: Number.isFinite(temperature) ? temperature : 0.2,
    maxTokens,
    timeoutMs,
    maxSteps,
    reasoning,
    apiKey,
    modelLaunchCommand
  };
}

/* ============================================================================
   WORKSPACE SANDBOX & INTERNAL TOOLS FOR LOCAL WORKER SUB-AGENT
   ============================================================================ */

function resolveWorkspacePath(workspaceDir, targetPath) {
  const root = path.resolve(workspaceDir);
  const resolved = path.resolve(root, targetPath || ".");
  const rootCmp = process.platform === "win32" ? root.toLowerCase() : root;
  const resCmp = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  if (resCmp !== rootCmp && !resCmp.startsWith(rootCmp + path.sep)) {
    throw new Error(`Path escapes workspace root: ${targetPath}`);
  }
  return { root, resolved };
}

function truncateText(str, maxChars = 16000) {
  if (typeof str !== "string") return "";
  if (str.length <= maxChars) return str;
  const half = Math.floor(maxChars * 0.65);
  const tail = maxChars - half;
  return `${str.slice(0, half)}\n\n... [truncated ${str.length - maxChars} chars] ...\n\n${str.slice(-tail)}`;
}

async function execShell(command, cwd, timeoutSec = 45) {
  const clampedSec = Math.max(5, Math.min(180, Number(timeoutSec) || 45));
  return new Promise((resolve) => {
    const isWin = process.platform === "win32";
    const shellBin = isWin ? "powershell.exe" : "/bin/sh";
    const shellArgs = isWin
      ? ["-NoProfile", "-NonInteractive", "-Command", command]
      : ["-c", command];

    execFile(
      shellBin,
      shellArgs,
      { cwd, timeout: clampedSec * 1000, maxBuffer: 2 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        const exitCode = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        const timedOut = Boolean(err && err.killed);
        resolve({
          exit_code: exitCode,
          timed_out: timedOut,
          stdout: truncateText(stdout || "", 10000),
          stderr: truncateText(stderr || "", 6000)
        });
      }
    );
  });
}

async function listDirectoryRecursive(dir, root, maxDepth = 3, currentDepth = 0, out = []) {
  if (currentDepth > maxDepth || out.length >= 250) return out;
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (out.length >= 250) break;
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "__pycache__" ||
      entry.name === ".venv"
    ) {
      continue;
    }
    const full = path.join(dir, entry.name);
    const rel = path.relative(root, full).replace(/\\/g, "/");
    if (entry.isDirectory()) {
      out.push(rel + "/");
      if (currentDepth < maxDepth) {
        await listDirectoryRecursive(full, root, maxDepth, currentDepth + 1, out);
      }
    } else {
      out.push(rel);
    }
  }
  return out;
}

async function searchInWorkspace(dir, root, query, isRegex, results = [], state = { filesScanned: 0 }) {
  if (results.length >= 60 || state.filesScanned >= 600) return results;
  let matcher;
  try {
    matcher = isRegex ? new RegExp(query, "i") : null;
  } catch (e) {
    throw new Error(`Invalid regex: ${e.message}`);
  }
  const qLower = query.toLowerCase();

  async function walk(cur) {
    if (results.length >= 60 || state.filesScanned >= 600) return;
    const entries = await fsp.readdir(cur, { withFileTypes: true });
    for (const entry of entries) {
      if (results.length >= 60 || state.filesScanned >= 600) break;
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "dist" ||
        entry.name === "build" ||
        entry.name === ".venv"
      ) {
        continue;
      }
      const full = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else {
        state.filesScanned++;
        try {
          const stat = await fsp.stat(full);
          if (stat.size > 512 * 1024) continue;
          const text = await fsp.readFile(full, "utf8");
          if (text.includes("\u0000")) continue;
          const lines = text.split(/\r?\n/);
          const rel = path.relative(root, full).replace(/\\/g, "/");
          for (let i = 0; i < lines.length; i++) {
            const ln = lines[i];
            const hit = matcher ? matcher.test(ln) : ln.toLowerCase().includes(qLower);
            if (hit) {
              results.push(`${rel}:${i + 1}: ${ln.trim().slice(0, 180)}`);
              if (results.length >= 60) break;
            }
          }
        } catch (_) {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(dir);
  return results;
}

function getWorkerToolSchemas(allowShell) {
  const tools = [
    {
      type: "function",
      function: {
        name: "read_file",
        description: "Read a text file inside the workspace. Use start_line/end_line (1-based) for large files.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative or absolute path inside workspace." },
            start_line: { type: "integer", description: "Optional 1-based start line." },
            end_line: { type: "integer", description: "Optional 1-based end line (inclusive)." }
          },
          required: ["path"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "write_file",
        description:
          "Create or overwrite a file inside the workspace. Parent directories are created automatically. Write complete code with no placeholders.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Relative or absolute path inside workspace." },
            content: { type: "string", description: "Complete file content." }
          },
          required: ["path", "content"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "edit_file",
        description:
          "Replace exact text inside an existing file. Target must match existing text verbatim including indentation.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "File path inside workspace." },
            target: { type: "string", description: "Exact substring to replace." },
            replacement: { type: "string", description: "Replacement text." },
            replace_all: {
              type: "boolean",
              description: "Replace all occurrences (default false; fails if ambiguous when false)."
            }
          },
          required: ["path", "target", "replacement"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "delete_file",
        description: "Delete a single file inside the workspace.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "File path inside workspace." }
          },
          required: ["path"]
        }
      }
    },
    {
      type: "function",
      function: {
        name: "list_dir",
        description: "List files and directories inside the workspace.",
        parameters: {
          type: "object",
          properties: {
            path: { type: "string", description: "Subdirectory relative to workspace (default '.')." },
            max_depth: { type: "integer", description: "Max recursion depth (default 3, max 5)." }
          }
        }
      }
    },
    {
      type: "function",
      function: {
        name: "search_files",
        description: "Search for text or regex across files in the workspace.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string", description: "Text or regex pattern to search." },
            path: { type: "string", description: "Optional subdirectory to limit search." },
            is_regex: { type: "boolean", description: "Interpret query as regex (default false)." }
          },
          required: ["query"]
        }
      }
    }
  ];

  if (allowShell) {
    tools.push({
      type: "function",
      function: {
        name: "run_command",
        description:
          "Execute a shell command inside the workspace (PowerShell on Windows, /bin/sh on macOS/Linux). Use for builds, tests, linters, and syntax checks.",
        parameters: {
          type: "object",
          properties: {
            command: { type: "string", description: "Shell command to run." },
            timeout_sec: { type: "integer", description: "Timeout in seconds (default 45, max 180)." }
          },
          required: ["command"]
        }
      }
    });
  }

  return tools;
}

async function executeWorkerTool(name, args, workspaceDir, allowShell, tracker) {
  try {
    if (name === "read_file") {
      const { resolved } = resolveWorkspacePath(workspaceDir, args.path);
      const raw = await fsp.readFile(resolved, "utf8");
      const lines = raw.split(/\r?\n/);
      const s = Math.max(1, Number(args.start_line) || 1);
      const e = Math.min(lines.length, Number(args.end_line) || Math.min(lines.length, s + 599));
      const slice = lines.slice(s - 1, e).map((l, idx) => `${s + idx}: ${l}`).join("\n");
      return truncateText(`File: ${resolved} (lines ${s}-${e} of ${lines.length})\n${slice}`, 24000);
    }

    if (name === "write_file") {
      const { root, resolved } = resolveWorkspacePath(workspaceDir, args.path);
      await fsp.mkdir(path.dirname(resolved), { recursive: true });
      const contentStr = String(args.content ?? "");
      await fsp.writeFile(resolved, contentStr, "utf8");
      const rel = path.relative(root, resolved).replace(/\\/g, "/");
      tracker.filesChanged.add(rel);
      const lineCount = contentStr.split(/\r?\n/).length;
      return `OK: wrote ${rel} (${lineCount} lines, ${Buffer.byteLength(contentStr, "utf8")} bytes)`;
    }

    if (name === "edit_file") {
      const { root, resolved } = resolveWorkspacePath(workspaceDir, args.path);
      const original = await fsp.readFile(resolved, "utf8");
      const target = String(args.target ?? "");
      const replacement = String(args.replacement ?? "");
      if (!target) return "ERROR: target cannot be empty";
      const occurrences = original.split(target).length - 1;
      if (occurrences === 0) return `ERROR: target string not found in ${args.path}`;
      if (occurrences > 1 && !args.replace_all) {
        return `ERROR: target appeared ${occurrences} times in ${args.path}. Provide more surrounding context or set replace_all=true.`;
      }
      const updated = args.replace_all
        ? original.split(target).join(replacement)
        : original.replace(target, replacement);
      await fsp.writeFile(resolved, updated, "utf8");
      const rel = path.relative(root, resolved).replace(/\\/g, "/");
      tracker.filesChanged.add(rel);
      return `OK: edited ${rel} (${args.replace_all ? occurrences : 1} replacement(s))`;
    }

    if (name === "delete_file") {
      const { root, resolved } = resolveWorkspacePath(workspaceDir, args.path);
      if (resolved === root) return "ERROR: cannot delete workspace root";
      const stat = await fsp.stat(resolved);
      if (stat.isDirectory()) return "ERROR: delete_file only deletes files, not directories";
      await fsp.unlink(resolved);
      const rel = path.relative(root, resolved).replace(/\\/g, "/");
      tracker.filesChanged.add(`${rel} (deleted)`);
      return `OK: deleted ${rel}`;
    }

    if (name === "list_dir") {
      const { root, resolved } = resolveWorkspacePath(workspaceDir, args.path || ".");
      const depth = Math.max(0, Math.min(5, Number(args.max_depth ?? 3)));
      const items = await listDirectoryRecursive(resolved, root, depth);
      return items.length ? items.join("\n") : "(empty directory)";
    }

    if (name === "search_files") {
      const { root, resolved } = resolveWorkspacePath(workspaceDir, args.path || ".");
      const matches = await searchInWorkspace(resolved, root, String(args.query || ""), Boolean(args.is_regex));
      return matches.length ? matches.join("\n") : "No matches found.";
    }

    if (name === "run_command") {
      if (!allowShell) return "ERROR: shell execution is disabled for this task.";
      const cmd = String(args.command || "").trim();
      if (!cmd) return "ERROR: empty command";
      const res = await execShell(cmd, path.resolve(workspaceDir), args.timeout_sec);
      tracker.commandsRun.push({
        command: cmd.slice(0, 140),
        exit_code: res.exit_code,
        timed_out: res.timed_out
      });
      return JSON.stringify(res);
    }

    return `ERROR: unknown tool "${name}"`;
  } catch (err) {
    return `ERROR (${name}): ${err.message}`;
  }
}

/* ============================================================================
   TOOL-CALL & THINK-TAG FALLBACK HELPERS FOR LOCAL QUANTIZED MODELS
   ============================================================================ */

function stripThinkBlocks(text) {
  if (typeof text !== "string") return "";
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export function extractFallbackToolCalls(rawContent) {
  if (typeof rawContent !== "string" || !rawContent) {
    return { cleanedContent: rawContent || "", toolCalls: [] };
  }

  const toolCalls = [];
  let cleaned = rawContent;

  const patterns = [
    /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi,
    /```tool_call\s*([\s\S]*?)\s*```/gi
  ];

  let idx = 0;
  for (const re of patterns) {
    cleaned = cleaned.replace(re, (full, inner) => {
      try {
        const parsed = JSON.parse(inner.trim());
        const name = parsed?.name || parsed?.function?.name;
        const argsObj = parsed?.arguments ?? parsed?.parameters ?? parsed?.function?.arguments ?? {};
        if (!name || typeof name !== "string") return full;
        const argStr = typeof argsObj === "string" ? argsObj : JSON.stringify(argsObj);
        toolCalls.push({
          id: `fallback_call_${Date.now()}_${idx++}`,
          type: "function",
          function: { name, arguments: argStr }
        });
        return "";
      } catch (_) {
        return full;
      }
    });
  }

  return { cleanedContent: cleaned.trim(), toolCalls };
}

function normalizeToolCallList(rawCalls) {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((tc, idx) => {
      const fnName = tc?.function?.name || tc?.name || "";
      if (!fnName) return null;
      const rawArgs = tc?.function?.arguments ?? tc?.arguments ?? {};
      const argStr = typeof rawArgs === "string" ? rawArgs : JSON.stringify(rawArgs);
      return {
        id: tc?.id || `local_call_${Date.now()}_${idx}`,
        type: "function",
        function: { name: fnName, arguments: argStr }
      };
    })
    .filter(Boolean);
}

/* ============================================================================
   LOCAL BACKEND CLIENTS: OLLAMA (/api/chat) & LLAMA.CPP (/v1/chat/completions)
   ============================================================================ */

async function fetchJsonWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(timer);
    const rawText = await resp.text();
    let data = null;
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      data = null;
    }
    return { ok: resp.ok, status: resp.status, rawText, data };
  } catch (err) {
    clearTimeout(timer);
    if (err.name === "AbortError") {
      throw new Error(`Local model request timed out after ${timeoutMs}ms (${url})`);
    }
    throw new Error(`Could not connect to local model at ${url}: ${err.message}`);
  }
}

function toOllamaMessages(messages) {
  return messages.map((m) => {
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.tool_calls.map((tc) => {
          let parsedArgs = {};
          try {
            parsedArgs =
              typeof tc.function?.arguments === "string"
                ? JSON.parse(tc.function.arguments || "{}")
                : tc.function?.arguments || {};
          } catch (_) {
            parsedArgs = {};
          }
          return {
            function: {
              name: tc.function?.name || "",
              arguments: parsedArgs
            }
          };
        })
      };
    }
    if (m.role === "tool") {
      const entry = { role: "tool", content: String(m.content ?? "") };
      if (m.tool_name) entry.tool_name = m.tool_name;
      return entry;
    }
    return { role: m.role, content: String(m.content ?? "") };
  });
}

async function callOllama(cfg, { messages, tools, reasoning, temperature }) {
  if (!cfg.model) {
    throw new Error(
      `No Ollama model configured in ${cfg.configPath}. Run /worker-setup or set "model" in worker.config.json.`
    );
  }

  const origin = cfg.baseUrl.replace(/\/v1$/i, "").replace(/\/+$/, "");
  const url = `${origin}/api/chat`;
  const temp = typeof temperature === "number" ? temperature : cfg.temperature;
  const useThinking = typeof reasoning === "boolean" ? reasoning : cfg.reasoning;

  const baseBody = {
    model: cfg.model,
    messages: toOllamaMessages(messages),
    stream: false,
    keep_alive: cfg.keepAlive,
    options: {
      num_ctx: cfg.contextLength,
      temperature: temp,
      num_predict: cfg.maxTokens
    }
  };

  if (tools && tools.length > 0) {
    baseBody.tools = tools;
  }

  // Try with `think` parameter first; if older Ollama or non-thinking model rejects it (HTTP 400), retry cleanly without it.
  let body = { ...baseBody, think: useThinking };
  let res = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    },
    cfg.timeoutMs
  );

  if (!res.ok && res.status === 400 && /think/i.test(res.rawText || "")) {
    body = { ...baseBody };
    res = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      },
      cfg.timeoutMs
    );
  }

  if (!res.ok) {
    const errMsg = res.data?.error || res.rawText.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(`Ollama error (HTTP ${res.status}): ${errMsg}`);
  }

  const msg = res.data?.message;
  if (!msg) {
    throw new Error(`Malformed Ollama response: ${res.rawText.slice(0, 240)}`);
  }

  let toolCalls = normalizeToolCallList(msg.tool_calls);
  let content = msg.content || "";
  if (toolCalls.length === 0 && tools && tools.length > 0) {
    const fb = extractFallbackToolCalls(content);
    if (fb.toolCalls.length > 0) {
      toolCalls = fb.toolCalls;
      content = fb.cleanedContent;
    }
  }

  const promptTokens = Number(res.data?.prompt_eval_count || 0);
  const completionTokens = Number(res.data?.eval_count || 0);
  const evalDurationNs = Number(res.data?.eval_duration || 0);
  const tokensPerSec =
    completionTokens > 0 && evalDurationNs > 0
      ? Number((completionTokens / (evalDurationNs / 1e9)).toFixed(2))
      : null;

  return {
    message: {
      role: "assistant",
      content,
      tool_calls: toolCalls
    },
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens
    },
    tokens_per_sec: tokensPerSec,
    model: res.data?.model || cfg.model,
    backend: "ollama"
  };
}

async function callLlamaCpp(cfg, { messages, tools, temperature }) {
  const cleanBase = cfg.baseUrl.replace(/\/+$/, "");
  const url = /\/v1$/i.test(cleanBase)
    ? `${cleanBase}/chat/completions`
    : `${cleanBase}/v1/chat/completions`;
  const temp = typeof temperature === "number" ? temperature : cfg.temperature;

  const openAiMessages = messages.map((m) => {
    if (m.role === "tool") {
      return {
        role: "tool",
        tool_call_id: m.tool_call_id,
        content: String(m.content ?? "")
      };
    }
    if (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
      return {
        role: "assistant",
        content: m.content || "",
        tool_calls: m.tool_calls
      };
    }
    return { role: m.role, content: String(m.content ?? "") };
  });

  const body = {
    model: cfg.model || "local",
    messages: openAiMessages,
    temperature: temp,
    max_tokens: cfg.maxTokens
  };

  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const headers = { "Content-Type": "application/json" };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  const res = await fetchJsonWithTimeout(
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify(body)
    },
    cfg.timeoutMs
  );

  if (!res.ok) {
    const errMsg = res.data?.error?.message || res.data?.error || res.rawText.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(`llama.cpp error (HTTP ${res.status}): ${errMsg}`);
  }

  const msg = res.data?.choices?.[0]?.message;
  if (!msg) {
    throw new Error(`Malformed llama.cpp response: ${res.rawText.slice(0, 240)}`);
  }

  let toolCalls = normalizeToolCallList(msg.tool_calls);
  let content = msg.content || "";
  if (toolCalls.length === 0 && tools && tools.length > 0) {
    const fb = extractFallbackToolCalls(content);
    if (fb.toolCalls.length > 0) {
      toolCalls = fb.toolCalls;
      content = fb.cleanedContent;
    }
  }

  const u = res.data?.usage || {};
  const promptTokens = Number(u.prompt_tokens || 0);
  const completionTokens = Number(u.completion_tokens || 0);
  const tps = res.data?.timings?.predicted_per_second;

  return {
    message: {
      role: "assistant",
      content,
      tool_calls: toolCalls
    },
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: Number(u.total_tokens || promptTokens + completionTokens)
    },
    tokens_per_sec: typeof tps === "number" ? Number(tps.toFixed(2)) : null,
    model: res.data?.model || cfg.model || "local",
    backend: cfg.backend
  };
}

async function callLocalBackend(cfg, req) {
  if (cfg.configError) {
    throw new Error(cfg.configError);
  }
  if (cfg.backend === "ollama") {
    return callOllama(cfg, req);
  }
  if (cfg.backend === "llamacpp" || cfg.backend === "openai-compatible") {
    return callLlamaCpp(cfg, req);
  }
  throw new Error(
    `Unsupported local backend "${cfg.backend}" in ${cfg.configPath}. Supported backends: "ollama", "llamacpp", "openai-compatible".`
  );
}

/* ============================================================================
   MCP TOOL IMPLEMENTATIONS
   ============================================================================ */

async function handleWorkerAgent(args) {
  const cfg = loadConfig();
  const task = String(args.task || "").trim();
  const workspaceDir = String(args.workspace_dir || "").trim();
  if (!task) throw new Error("Missing required parameter: task");
  if (!workspaceDir) throw new Error("Missing required parameter: workspace_dir");

  const resolvedRoot = path.resolve(workspaceDir);
  if (!fs.existsSync(resolvedRoot)) {
    await fsp.mkdir(resolvedRoot, { recursive: true });
  }

  const maxSteps = Math.max(1, Math.min(32, Number(args.max_steps) || cfg.maxSteps));
  const allowShell = args.allow_shell !== false;
  const reasoning = typeof args.reasoning === "boolean" ? args.reasoning : cfg.reasoning;
  const temperature = typeof args.temperature === "number" ? args.temperature : cfg.temperature;
  const contextFiles = Array.isArray(args.context_files) ? args.context_files : [];

  const preloaded = [];
  for (const cf of contextFiles.slice(0, 10)) {
    try {
      const { root, resolved } = resolveWorkspacePath(resolvedRoot, cf);
      const txt = await fsp.readFile(resolved, "utf8");
      const rel = path.relative(root, resolved).replace(/\\/g, "/");
      preloaded.push(`--- FILE: ${rel} ---\n${truncateText(txt, 18000)}`);
    } catch (e) {
      preloaded.push(`--- FILE: ${cf} (unreadable: ${e.message}) ---`);
    }
  }

  const systemPrompt = [
    "You are Local Worker, a precise autonomous coding sub-agent operating inside a local workspace.",
    "Rules:",
    "- Use the provided tools (read_file, write_file, edit_file, delete_file, list_dir, search_files, run_command) to complete the task thoroughly.",
    "- Write complete, production-ready code with zero placeholders or TODO stubs.",
    "- Verify your changes before finishing (syntax check, build, or tests via run_command if allowed).",
    "- Keep your final response short and factual: files created/edited, verification results, and any remaining issues. Do not paste full file contents."
  ].join("\n");

  const userContent = preloaded.length
    ? `Workspace: ${resolvedRoot}\n\nTask:\n${task}\n\nPreloaded context files:\n${preloaded.join("\n\n")}`
    : `Workspace: ${resolvedRoot}\n\nTask:\n${task}`;

  const messages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: userContent }
  ];

  const tools = getWorkerToolSchemas(allowShell);
  const tracker = { filesChanged: new Set(), commandsRun: [] };
  const totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const speeds = [];
  let modelUsed = cfg.model;
  let finalSummary = "";
  let stepsUsed = 0;

  for (let step = 1; step <= maxSteps; step++) {
    stepsUsed = step;
    const res = await callLocalBackend(cfg, { messages, tools, reasoning, temperature });
    modelUsed = res.model;
    if (typeof res.tokens_per_sec === "number") speeds.push(res.tokens_per_sec);

    const u = res.usage || {};
    totalUsage.prompt_tokens += Number(u.prompt_tokens || 0);
    totalUsage.completion_tokens += Number(u.completion_tokens || 0);
    totalUsage.total_tokens += Number(u.total_tokens || 0);

    const msg = res.message;
    const assistantEntry = { role: "assistant", content: msg.content || "" };
    if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
      assistantEntry.tool_calls = msg.tool_calls;
    }
    messages.push(assistantEntry);

    if (!msg.tool_calls || msg.tool_calls.length === 0) {
      finalSummary = stripThinkBlocks(msg.content || "") || "Completed.";
      break;
    }

    for (const tc of msg.tool_calls) {
      const fnName = tc.function?.name || "";
      let parsedArgs = {};
      try {
        parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch (e) {
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          tool_name: fnName,
          content: `ERROR: invalid JSON arguments for ${fnName}: ${e.message}`
        });
        continue;
      }
      const toolOut = await executeWorkerTool(fnName, parsedArgs, resolvedRoot, allowShell, tracker);
      messages.push({
        role: "tool",
        tool_call_id: tc.id,
        tool_name: fnName,
        content: toolOut
      });
    }

    if (step === maxSteps) {
      finalSummary = `Reached max_steps (${maxSteps}). Review files_changed and continue with another call if needed.`;
    }
  }

  const avgTps = speeds.length
    ? Number((speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(2))
    : null;

  return {
    status: "ok",
    summary: truncateText(finalSummary, 4000),
    files_changed: Array.from(tracker.filesChanged),
    commands_run: tracker.commandsRun,
    steps_used: stepsUsed,
    backend: cfg.backend,
    model_used: modelUsed,
    tokens_per_sec: avgTps,
    usage: totalUsage
  };
}

async function handleWorkerAsk(args) {
  const cfg = loadConfig();
  const prompt = String(args.prompt || "").trim();
  if (!prompt) throw new Error("Missing required parameter: prompt");
  const system = String(args.system || "You are a concise, accurate local engineering assistant. No filler.").trim();
  const reasoning = typeof args.reasoning === "boolean" ? args.reasoning : false;
  const temperature = typeof args.temperature === "number" ? args.temperature : cfg.temperature;

  let contextBlock = "";
  if (args.workspace_dir && Array.isArray(args.context_files) && args.context_files.length > 0) {
    const chunks = [];
    for (const cf of args.context_files.slice(0, 8)) {
      const { root, resolved } = resolveWorkspacePath(args.workspace_dir, cf);
      const txt = await fsp.readFile(resolved, "utf8");
      const rel = path.relative(root, resolved).replace(/\\/g, "/");
      chunks.push(`--- FILE: ${rel} ---\n${truncateText(txt, 18000)}`);
    }
    contextBlock = `\n\nContext files:\n${chunks.join("\n\n")}`;
  }

  const res = await callLocalBackend(cfg, {
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt + contextBlock }
    ],
    tools: null,
    reasoning,
    temperature
  });

  return {
    status: "ok",
    response: truncateText(stripThinkBlocks(res.message.content || ""), 24000),
    backend: cfg.backend,
    model_used: res.model,
    tokens_per_sec: res.tokens_per_sec,
    usage: res.usage
  };
}

function ollamaModelMatches(installedNames, configuredModel) {
  if (!configuredModel) return false;
  const target = configuredModel.toLowerCase();
  return installedNames.some((n) => {
    const lower = n.toLowerCase();
    return lower === target || lower === `${target}:latest` || `${lower}:latest` === target;
  });
}

async function handleWorkerHealth() {
  const cfg = loadConfig();
  const result = {
    status: "not_ready",
    backend: cfg.backend,
    base_url: cfg.baseUrl,
    model: cfg.model || null,
    context_length: cfg.contextLength,
    timeout_ms: cfg.timeoutMs,
    config_file: cfg.configPath,
    config_exists: cfg.configExists,
    config_error: cfg.configError,
    endpoint_reachable: false,
    model_available: false,
    details: null,
    error: null
  };

  if (cfg.configError) {
    result.error = cfg.configError;
    return result;
  }

  try {
    if (cfg.backend === "ollama") {
      const origin = cfg.baseUrl.replace(/\/v1$/i, "").replace(/\/+$/, "");
      const tagsRes = await fetchJsonWithTimeout(`${origin}/api/tags`, { method: "GET" }, 8000);
      if (!tagsRes.ok) {
        result.error = `Ollama /api/tags returned HTTP ${tagsRes.status}`;
        return result;
      }
      result.endpoint_reachable = true;
      const models = (tagsRes.data?.models || []).map((m) => m.name).filter(Boolean);
      const found = ollamaModelMatches(models, cfg.model);
      result.model_available = found;
      result.details = {
        installed_models_count: models.length,
        installed_models: models.slice(0, 20)
      };
      if (!cfg.model) {
        result.error = "No model configured in worker.config.json. Run /worker-setup.";
      } else if (!found) {
        result.error = `Configured model "${cfg.model}" is not pulled in Ollama. Run: ollama pull ${cfg.model}`;
      } else {
        result.status = "ready";
      }
      return result;
    }

    if (cfg.backend === "llamacpp" || cfg.backend === "openai-compatible") {
      const origin = cfg.baseUrl.replace(/\/v1$/i, "").replace(/\/+$/, "");
      const headers = cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {};
      let healthState = null;

      if (cfg.backend === "llamacpp") {
        const hRes = await fetchJsonWithTimeout(`${origin}/health`, { method: "GET", headers }, 8000);
        if (hRes.status === 503) {
          result.endpoint_reachable = true;
          result.status = "loading";
          result.error = "llama-server is reachable but still loading the model (HTTP 503). Retry in a few seconds.";
          return result;
        }
        if (hRes.ok) {
          result.endpoint_reachable = true;
          healthState = hRes.data || { status: "ok" };
        }
      }

      const mRes = await fetchJsonWithTimeout(`${origin}/v1/models`, { method: "GET", headers }, 8000);
      if (mRes.ok) {
        result.endpoint_reachable = true;
        const modelIds = (mRes.data?.data || []).map((m) => m.id).filter(Boolean);
        result.model_available = modelIds.length > 0 || Boolean(healthState);
        result.details = { health: healthState, loaded_models: modelIds };
        result.status = result.model_available ? "ready" : "not_ready";
      } else if (healthState) {
        result.model_available = true;
        result.details = { health: healthState };
        result.status = "ready";
      } else {
        result.error = `Local server returned HTTP ${mRes.status} on /v1/models`;
      }
      return result;
    }

    result.error = `Unsupported backend "${cfg.backend}". Use "ollama" or "llamacpp".`;
    return result;
  } catch (err) {
    result.error = err.message;
    return result;
  }
}

/* ============================================================================
   MCP STDIO JSON-RPC 2.0 TRANSPORT (NDJSON + Content-Length Framing)
   ============================================================================ */

const MCP_TOOLS = [
  {
    name: "worker_agent",
    description:
      "Delegate a full coding, editing, refactoring, 3D/web generation, or testing task to your locally hosted AI worker (Ollama or llama.cpp). The worker autonomously reads/writes/edits files and runs shell commands inside workspace_dir, returning a compact summary, files_changed, commands_run, and token stats.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "Clear, self-contained task specification and acceptance criteria." },
        workspace_dir: { type: "string", description: "Absolute path to the project workspace directory." },
        context_files: {
          type: "array",
          items: { type: "string" },
          description: "Optional relative file paths to preload into the worker's first turn."
        },
        max_steps: { type: "integer", description: "Max tool-calling steps (default from config, max 32)." },
        allow_shell: { type: "boolean", description: "Allow worker to run build/test shell commands (default true)." },
        reasoning: {
          type: "boolean",
          description: "Enable/disable thinking mode on supported local models (default from worker.config.json)."
        },
        temperature: { type: "number", description: "Optional sampling temperature override (default 0.2)." }
      },
      required: ["task", "workspace_dir"]
    }
  },
  {
    name: "worker_ask",
    description:
      "Single-turn local query without file writes or tool execution. Ideal for summaries, code reviews, log analysis, or standalone snippets.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Prompt for the local worker model." },
        system: { type: "string", description: "Optional system prompt." },
        workspace_dir: { type: "string", description: "Optional workspace root when passing context_files." },
        context_files: {
          type: "array",
          items: { type: "string" },
          description: "Optional relative workspace files to attach."
        },
        reasoning: { type: "boolean", description: "Enable/disable thinking mode (default false for fast answers)." },
        temperature: { type: "number", description: "Optional temperature override." }
      },
      required: ["prompt"]
    }
  },
  {
    name: "worker_health",
    description:
      "Check worker.config.json, local Ollama or llama.cpp reachability, and model availability (uses zero tokens).",
    inputSchema: {
      type: "object",
      properties: {}
    }
  }
];

let useContentLengthFraming = false;

function sendJsonRpc(obj) {
  const payload = JSON.stringify(obj);
  if (useContentLengthFraming) {
    const bytes = Buffer.byteLength(payload, "utf8");
    process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${payload}`);
  } else {
    process.stdout.write(`${payload}\n`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  try {
    if (method === "initialize") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params?.protocolVersion || "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
        }
      });
      return;
    }

    if (method === "ping") {
      sendJsonRpc({ jsonrpc: "2.0", id, result: {} });
      return;
    }

    if (method === "tools/list") {
      sendJsonRpc({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
      return;
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      let resultObj;
      if (toolName === "worker_agent") {
        resultObj = await handleWorkerAgent(toolArgs);
      } else if (toolName === "worker_ask") {
        resultObj = await handleWorkerAsk(toolArgs);
      } else if (toolName === "worker_health") {
        resultObj = await handleWorkerHealth();
      } else {
        sendJsonRpc({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Unknown tool: ${toolName}` }]
          }
        });
        return;
      }

      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(resultObj, null, 2) }]
        }
      });
      return;
    }

    sendJsonRpc({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` }
    });
  } catch (err) {
    if (method === "tools/call") {
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `local-worker error: ${err.message}` }]
        }
      });
    } else {
      sendJsonRpc({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err.message }
      });
    }
  }
}

let inputBuf = Buffer.alloc(0);

let inFlightRequests = 0;
let stdinEnded = false;

function maybeExitAfterDrain() {
  if (stdinEnded && inFlightRequests === 0) {
    process.exit(0);
  }
}

function dispatchRequest(msg) {
  inFlightRequests++;
  Promise.resolve(handleRequest(msg))
    .catch((err) => {
      process.stderr.write(`Request dispatch error: ${err.stack || err.message}\n`);
    })
    .finally(() => {
      inFlightRequests--;
      maybeExitAfterDrain();
    });
}

function drainInputBuffer() {
  while (inputBuf.length > 0) {
    if (!useContentLengthFraming) {
      let start = 0;
      while (
        start < inputBuf.length &&
        (inputBuf[start] === 0x0a || inputBuf[start] === 0x0d || inputBuf[start] === 0x20 || inputBuf[start] === 0x09)
      ) {
        start++;
      }
      if (start > 0) inputBuf = inputBuf.subarray(start);
      if (inputBuf.length === 0) return;

      if (inputBuf.subarray(0, 15).toString("ascii").toLowerCase().startsWith("content-length:")) {
        useContentLengthFraming = true;
      }
    }

    if (useContentLengthFraming) {
      const sepIdx = inputBuf.indexOf("\r\n\r\n");
      if (sepIdx === -1) return;
      const header = inputBuf.subarray(0, sepIdx).toString("ascii");
      const m = header.match(/content-length:\s*(\d+)/i);
      if (!m) {
        inputBuf = inputBuf.subarray(sepIdx + 4);
        continue;
      }
      const len = parseInt(m[1], 10);
      const totalNeeded = sepIdx + 4 + len;
      if (inputBuf.length < totalNeeded) return;
      const body = inputBuf.subarray(sepIdx + 4, totalNeeded).toString("utf8");
      inputBuf = inputBuf.subarray(totalNeeded);
      try {
        dispatchRequest(JSON.parse(body));
      } catch (e) {
        process.stderr.write(`Parse error: ${e.message}\n`);
      }
    } else {
      const nlIdx = inputBuf.indexOf(0x0a);
      if (nlIdx === -1) return;
      const line = inputBuf.subarray(0, nlIdx).toString("utf8").trim();
      inputBuf = inputBuf.subarray(nlIdx + 1);
      if (!line) continue;
      try {
        dispatchRequest(JSON.parse(line));
      } catch (e) {
        process.stderr.write(`Parse error: ${e.message}\n`);
      }
    }
  }
}

/* ============================================================================
   CLI ENTRYPOINT (--health, --version, or stdio MCP server)
   ============================================================================ */

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const flag = process.argv[2];

  if (flag === "--version" || flag === "-v") {
    console.log(`${SERVER_NAME} v${SERVER_VERSION}`);
    process.exit(0);
  }

  if (flag === "--health") {
    handleWorkerHealth()
      .then((res) => {
        console.log(JSON.stringify(res, null, 2));
        process.exit(res.status === "ready" ? 0 : 1);
      })
      .catch((err) => {
        console.error(JSON.stringify({ status: "error", error: err.message }, null, 2));
        process.exit(1);
      });
  } else {
    process.stdin.on("data", (chunk) => {
      inputBuf = Buffer.concat([inputBuf, chunk]);
      drainInputBuffer();
    });

    process.stdin.on("end", () => {
      stdinEnded = true;
      maybeExitAfterDrain();
    });

    process.on("uncaughtException", (err) => {
      process.stderr.write(`local-worker uncaughtException: ${err.stack || err.message}\n`);
    });

    process.on("unhandledRejection", (err) => {
      process.stderr.write(`local-worker unhandledRejection: ${err}\n`);
    });
  }
}
