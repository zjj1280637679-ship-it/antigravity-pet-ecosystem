/**
 * Data-driven 4-tier Policy Engine & Strict Hotkey Chord Validator.
 * Pure deterministic logic (zero OS IO) driven by specs/policy-tiers.json & specs/input-latch-fsm.json.
 */

function normalizeStr(v) {
  return typeof v === "string" ? v.trim().toLowerCase() : "";
}

export function sanitizeUiText(text, maxLen = 200) {
  if (typeof text !== "string") return "";
  const cleaned = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ").trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

/**
 * Eliminates levity-cua-driver run-002 defect V04-01b:
 * - Rejects empty chords, unknown keys, duplicate modifiers, forbidden Win/Meta keys,
 *   and modifier-only chords lacking a non-modifier primary key.
 */
export function parseAndValidateHotkey(keysStr, latchSpec, policySpec) {
  if (typeof keysStr !== "string" || !keysStr.trim()) {
    return { ok: false, code: "INVALID_CHORD_EMPTY", reason: "快捷键不能为空，例如 Ctrl+L 或 Enter" };
  }
  const grammar = latchSpec.chordGrammar;
  const parts = keysStr
    .split(grammar.separator)
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);

  if (parts.length === 0) {
    return { ok: false, code: "INVALID_CHORD_EMPTY", reason: "快捷键解析结果为空" };
  }

  const forbidden = new Set([
    ...(latchSpec.forbiddenModifiers || []),
    ...((policySpec?.tiers?.X_HARD_DENY?.rules || []).flatMap((r) => r.matchKeys || [])),
  ].map(normalizeStr));

  const validPrimary = new Set((grammar.validPrimaryKeys || []).map(normalizeStr));
  const modAliases = grammar.modifierAliases || {};

  const modifiers = [];
  const seenMods = new Set();
  let primary = null;

  for (let i = 0; i < parts.length; i += 1) {
    const token = parts[i];
    if (forbidden.has(token)) {
      return {
        ok: false,
        code: "DENY-WIN-KEY",
        hardDeny: true,
        reason: `禁止发送受限系统键 ${token}（DENY-WIN-KEY）`,
      };
    }
    const mappedMod = modAliases[token];
    if (mappedMod) {
      if (i === parts.length - 1 && grammar.requirePrimaryNonModifierKey) {
        return {
          ok: false,
          code: "INVALID_CHORD_MODIFIER_ONLY",
          reason: `快捷键「${keysStr}」缺少非修饰主键（V04-01b 防护）；若需持续按住修饰键请使用 key_hold / key_release`,
        };
      }
      if (!grammar.allowDuplicateModifiers && seenMods.has(mappedMod)) {
        return {
          ok: false,
          code: "INVALID_CHORD_DUPLICATE_MOD",
          reason: `快捷键包含重复修饰键 ${mappedMod}`,
        };
      }
      seenMods.add(mappedMod);
      modifiers.push(mappedMod);
    } else if (validPrimary.has(token)) {
      if (i !== parts.length - 1) {
        return {
          ok: false,
          code: "INVALID_CHORD_ORDER",
          reason: `主键 ${token} 必须位于快捷键末尾（格式：修饰键+主键）`,
        };
      }
      primary = token;
    } else {
      return {
        ok: false,
        code: "INVALID_CHORD_UNKNOWN_KEY",
        reason: `未知按键名「${token}」；字面文字请使用 key_text`,
      };
    }
  }

  if (grammar.requirePrimaryNonModifierKey && !primary) {
    return {
      ok: false,
      code: "INVALID_CHORD_NO_PRIMARY",
      reason: `快捷键「${keysStr}」缺少主键`,
    };
  }

  return {
    ok: true,
    modifiers,
    primary,
    normalized: [...modifiers, primary].join("+"),
  };
}

export function validateHoldableModifier(key, latchSpec, policySpec) {
  const token = normalizeStr(key);
  const forbidden = new Set([
    ...(latchSpec.forbiddenModifiers || []),
    ...((policySpec?.tiers?.X_HARD_DENY?.rules || []).flatMap((r) => r.matchKeys || [])),
  ].map(normalizeStr));
  if (forbidden.has(token)) {
    return {
      ok: false,
      hardDeny: true,
      code: "DENY-WIN-KEY",
      reason: `禁止持握受限系统键 ${token}`,
    };
  }
  const canonical = latchSpec.chordGrammar?.modifierAliases?.[token];
  if (!canonical || !(latchSpec.holdableModifiers || []).includes(canonical)) {
    return {
      ok: false,
      code: "INVALID_MODIFIER",
      reason: `仅支持持握修饰键 ${(latchSpec.holdableModifiers || []).join(" / ")}，收到 ${key}`,
    };
  }
  return { ok: true, modifier: canonical };
}

/**
 * Evaluate request against specs/policy-tiers.json.
 * @param {object} req
 *   - tool: string
 *   - action: string
 *   - isReadOnly: boolean
 *   - targetProcess?: string (exe basename)
 *   - targetPid?: number
 *   - targetTitle?: string
 *   - targetClassName?: string
 *   - targetElementName?: string
 *   - intent?: string
 *   - keys?: string
 *   - holdKey?: string
 *   - allowBrowserFallback?: boolean
 *   - hasValidApproval?: boolean
 * @param {object} ctx
 *   - mode: "safe_mode" | "trusted_workspace"
 *   - selfPids?: Set<number> | number[]
 * @param {object} specs
 */
export function evaluatePolicy(req, ctx, specs) {
  const policy = specs.policy;
  const latch = specs.inputLatch;
  const proc = normalizeStr(req.targetProcess);
  const title = normalizeStr(req.targetTitle);
  const elemName = normalizeStr(req.targetElementName);
  const intent = normalizeStr(req.intent);
  const className = req.targetClassName || "";
  const selfPids = ctx?.selfPids instanceof Set ? ctx.selfPids : new Set(ctx?.selfPids || []);

  // 1. Tier X — Hard Kernel Deny (Non-negotiable, applies even to trusted_workspace)
  for (const rule of policy.tiers.X_HARD_DENY.rules) {
    if (rule.matchProcesses && proc && rule.matchProcesses.some((p) => normalizeStr(p) === proc)) {
      return {
        tier: "X_HARD_DENY",
        allowed: false,
        ruleId: rule.id,
        reason: rule.reason,
        overridable: false,
      };
    }
    if (rule.matchSelfProcessTree && req.targetPid && selfPids.has(req.targetPid)) {
      return {
        tier: "X_HARD_DENY",
        allowed: false,
        ruleId: rule.id,
        reason: rule.reason,
        overridable: false,
      };
    }
    if (rule.matchIntents && intent && rule.matchIntents.some((m) => normalizeStr(m) === intent)) {
      return {
        tier: "X_HARD_DENY",
        allowed: false,
        ruleId: rule.id,
        reason: rule.reason,
        overridable: false,
      };
    }
  }

  // Validate hotkey or holdKey grammar & forbidden keys before allowing anything
  if (req.keys !== undefined) {
    const parsed = parseAndValidateHotkey(req.keys, latch, policy);
    if (!parsed.ok) {
      return {
        tier: parsed.hardDeny ? "X_HARD_DENY" : "INVALID_INPUT",
        allowed: false,
        ruleId: parsed.code,
        reason: parsed.reason,
        overridable: false,
      };
    }
  }
  if (req.holdKey !== undefined) {
    const parsed = validateHoldableModifier(req.holdKey, latch, policy);
    if (!parsed.ok) {
      return {
        tier: parsed.hardDeny ? "X_HARD_DENY" : "INVALID_INPUT",
        allowed: false,
        ruleId: parsed.code,
        reason: parsed.reason,
        overridable: false,
      };
    }
  }

  // Read-only session/observe/verify calls (on non-hard-denied targets) are auto-allowed
  if (req.isReadOnly) {
    return {
      tier: "A_AUTO_ALLOWED",
      allowed: true,
      ruleId: policy.tiers.A_AUTO_ALLOWED.readOnlyRuleId,
      reason: "只读感知或状态查询动作自动放行",
      overridable: true,
    };
  }

  // 2. Tier H — Mandatory Manual Takeover (Non-overridable on mutating actions)
  for (const rule of policy.tiers.H_MANUAL_TAKEOVER.rules) {
    const intentHit = rule.matchIntents && intent && rule.matchIntents.some((m) => normalizeStr(m) === intent);
    const titleHit =
      rule.matchTitleKeywords && title && rule.matchTitleKeywords.some((kw) => title.includes(normalizeStr(kw)));
    if (intentHit || titleHit) {
      return {
        tier: "H_MANUAL_TAKEOVER",
        allowed: false,
        requireTakeover: true,
        ruleId: rule.id,
        reason: rule.reason,
        overridable: false,
      };
    }
  }

  // 3. Tier 2 — Browser Delegation Guard (Prefer Chrome Bridge over blind pixel clicking)
  const bd = policy.browserDelegation;
  if (
    bd?.enabled &&
    proc &&
    bd.browserProcesses.some((p) => normalizeStr(p) === proc) &&
    !bd.exemptDialogClasses.includes(className) &&
    !req.allowBrowserFallback
  ) {
    return {
      tier: "B_BROWSER_DELEGATE",
      allowed: false,
      delegateTo: bd.preferredPlugins,
      ruleId: "ROUTE-TIER2-BROWSER",
      reason: `目标窗口属于浏览器（${proc}），请优先使用 ${bd.preferredPlugins.join(" / ")} 操作网页 DOM；若确需操作浏览器原生边框或下载栏，请显式传入 ${bd.allowNativeFallbackFlag}: true`,
      overridable: true,
    };
  }

  // 4. Tier C — Always Confirm at Action-Time (Safe Mode Blocking Gate)
  for (const rule of policy.tiers.C_ALWAYS_CONFIRM.rules) {
    const intentHit = rule.matchIntents && intent && rule.matchIntents.some((m) => normalizeStr(m) === intent);
    const elemHit =
      rule.matchElementKeywords &&
      elemName &&
      rule.matchElementKeywords.some((kw) => elemName.includes(normalizeStr(kw)));
    if (intentHit || elemHit) {
      if (req.hasValidApproval) {
        return {
          tier: "A_AUTO_ALLOWED",
          allowed: true,
          ruleId: `${rule.id}:APPROVED`,
          reason: `已验证单次审批凭据，放行动作（${rule.id}）`,
          overridable: false,
        };
      }
      return {
        tier: "C_ALWAYS_CONFIRM",
        allowed: false,
        requireApproval: true,
        ruleId: rule.id,
        reason: rule.reason,
        overridable: false,
      };
    }
  }

  // 5. Tier A — Auto-Allowed with full trace
  return {
    tier: "A_AUTO_ALLOWED",
    allowed: true,
    ruleId: policy.tiers.A_AUTO_ALLOWED.defaultRuleId,
    reason: "通过安全策略核验，允许执行并记录完整决策轨迹",
    overridable: true,
  };
}
