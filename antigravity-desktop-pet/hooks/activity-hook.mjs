#!/usr/bin/env node
/**
 * Standalone Antigravity Activity Hook for Desktop Pet.
 * Normalizes BOTH real Antigravity camelCase hook payloads (`hookEventName`, `toolCall.name`,
 * `toolCall.args`, `conversationId`) AND legacy snake_case payloads (`hook_event_name`,
 * `tool_name`, `tool_input`) and writes an atomic lightweight activity snapshot to
 * %APPDATA%/antigravity-desktop-pet/activity.json with Windows EPERM/EBUSY retry.
 * Zero dependency on any other plugin!
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function resolveDataDir() {
  const base = process.env.APPDATA || path.join(os.homedir(), ".config");
  return path.join(base, "antigravity-desktop-pet");
}

function classifyToolPhase(toolName, rawSummary) {
  const t = String(toolName || "").toLowerCase();
  if (!t) return { phase: "working", label: rawSummary || "处理任务中…" };
  if (t.includes("read") || t.includes("grep") || t.includes("find") || t.includes("list") || t.includes("observe")) {
    return { phase: "review", label: rawSummary || `查阅 · ${toolName}` };
  }
  if (t.includes("edit") || t.includes("write")) {
    return { phase: "working", label: rawSummary || `编写 · ${toolName}` };
  }
  if (t.includes("command") || t.includes("workflow")) {
    return { phase: "working", label: rawSummary || `执行 · ${toolName}` };
  }
  if (t.includes("ask_question")) {
    return { phase: "waiting", label: "等待你的确认…" };
  }
  return { phase: "working", label: rawSummary || `运行 · ${toolName}` };
}

export function normalizeHookPayload(payload = {}, env = process.env) {
  const safe = payload && typeof payload === "object" ? payload : {};
  const toolCall = safe.toolCall && typeof safe.toolCall === "object" ? safe.toolCall : null;

  const eventName = String(
    safe.hookEventName ||
    safe.hook_event_name ||
    safe.event ||
    env?.HOOK_EVENT ||
    ""
  ).trim();

  const toolName = String(
    toolCall?.name ||
    safe.toolName ||
    safe.tool_name ||
    safe.tool ||
    ""
  ).trim();

  const toolInput =
    (toolCall?.args && typeof toolCall.args === "object" ? toolCall.args : null) ||
    (safe.toolInput && typeof safe.toolInput === "object" ? safe.toolInput : null) ||
    (safe.tool_input && typeof safe.tool_input === "object" ? safe.tool_input : null) ||
    {};

  const conversationId = String(
    safe.conversationId ||
    safe.conversation_id ||
    ""
  ).trim();

  const toolSummary = String(
    toolInput.toolSummary ||
    toolInput.focus ||
    toolInput.Description ||
    ""
  ).trim();

  const hasError = Boolean(
    safe.error ||
    safe.isError ||
    safe.is_error ||
    safe.toolResponse?.error ||
    safe.tool_response?.error ||
    safe.toolResult?.isError ||
    safe.toolResult?.error
  );

  return { eventName, toolName, toolInput, toolSummary, conversationId, hasError };
}

export function buildActivityRecord(payload = {}, now = Date.now(), env = process.env) {
  const { eventName, toolName, toolSummary, conversationId, hasError } = normalizeHookPayload(payload, env);
  const eventLower = eventName.toLowerCase();
  const baseMeta = conversationId ? { conversationId } : {};

  if (eventLower === "stop") {
    return {
      status: "idle",
      phase: "done",
      label: "当前步骤已完成",
      event: "Stop",
      ...baseMeta,
      updatedAt: now,
    };
  }

  if (hasError) {
    return {
      status: "running",
      phase: "error",
      label: (toolSummary || `${toolName || "操作"}遇到异常`).slice(0, 72),
      event: eventName || "PostToolUse",
      ...baseMeta,
      updatedAt: now,
    };
  }

  if (eventLower === "preinvocation") {
    return {
      status: "running",
      phase: "working",
      label: (toolSummary || "思考与规划中…").slice(0, 72),
      event: "PreInvocation",
      ...baseMeta,
      updatedAt: now,
    };
  }

  if (eventLower === "postinvocation") {
    return {
      status: "idle",
      phase: "done",
      label: "本轮响应已完成",
      event: "PostInvocation",
      ...baseMeta,
      updatedAt: now,
    };
  }

  const c = classifyToolPhase(toolName, toolSummary);
  return {
    status: "running",
    phase: c.phase,
    label: c.label.slice(0, 72),
    event: eventName || "PostToolUse",
    ...baseMeta,
    updatedAt: now,
  };
}

async function atomicWriteJsonWithRetry(target, record) {
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record), "utf8");

  const maxAttempts = 6;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (err) {
      const code = err?.code;
      if ((code === "EPERM" || code === "EBUSY" || code === "EACCES") && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 15 * (attempt + 1)));
        continue;
      }
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }
}

async function main() {
  let raw = "";
  try {
    for await (const chunk of process.stdin) raw += chunk;
  } catch {
    return;
  }
  let payload = {};
  try {
    payload = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    payload = {};
  }

  const record = buildActivityRecord(payload, Date.now(), process.env);

  try {
    const target = path.join(resolveDataDir(), "activity.json");
    await atomicWriteJsonWithRetry(target, record);
  } catch {
    // Hook must never fail host turn
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join("hooks", "activity-hook.mjs"));
if (isEntrypoint) {
  main().catch(() => {});
}
