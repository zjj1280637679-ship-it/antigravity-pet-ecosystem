import { randomUUID } from "node:crypto";

export const SURFACES = Object.freeze(["desktop", "stage", "canvas"]);
export const DEFAULT_LEASE_OWNER = "pet-director";

function assertSurface(surface) {
  if (!SURFACES.includes(surface)) {
    throw new Error(`Unknown surface '${surface}' (expected one of: ${SURFACES.join(", ")})`);
  }
}

function sanitizePreLeaseState(preLeaseState) {
  const base = preLeaseState && typeof preLeaseState === "object" ? { ...preLeaseState } : {};
  delete base.persist;
  delete base.leaseId;
  delete base.leaseOwner;
  delete base.leaseTtlMs;
  delete base.releaseLease;
  return {
    ...base,
    visible: typeof base.visible === "boolean" ? base.visible : true,
    opacity: typeof base.opacity === "number" && Number.isFinite(base.opacity) ? base.opacity : 1
  };
}

function forceEphemeralPatch(patch) {
  const base = patch && typeof patch === "object" ? { ...patch } : {};
  return {
    ...base,
    persist: false
  };
}

const LEASE_META_KEYS = new Set(["persist", "leaseId", "leaseOwner", "leaseTtlMs", "releaseLease", "releaseLeaseId", "fence", "transition"]);

function extractPatchStateFields(patch) {
  const out = {};
  if (!patch || typeof patch !== "object") return out;
  for (const key of Object.keys(patch).sort()) {
    if (!LEASE_META_KEYS.has(key) && patch[key] !== undefined) {
      out[key] = patch[key];
    }
  }
  return out;
}

function patchStateEqual(a, b) {
  return JSON.stringify(extractPatchStateFields(a)) === JSON.stringify(extractPatchStateFields(b));
}

/**
 * Create a deterministic ephemeral lease ledger for desktop, stage, and canvas surfaces.
 * Guarantees:
 * - Every applied, renewed, and restored patch forces persist: false (DIR-REDLINE-03).
 * - acquireLease() NEVER overwrites preLeaseState while a lease is active or releasePending.
 * - Supports both synchronous single-phase releaseLease() and two-phase ACK-before-commit
 *   (markReleasePending -> HTTP 200 ACK -> commitRelease) to prevent lost restores (SC-01).
 */
export function createLeaseLedger(options = {}) {
  const leases = new Map(SURFACES.map((s) => [s, null]));
  const bootId = typeof options.bootId === "string" && options.bootId.trim()
    ? options.bootId.trim()
    : randomUUID();
  let leaseSeq = 0;
  let fenceSeq = 0;

  function nextFence() {
    fenceSeq += 1;
    return { bootId, seq: fenceSeq };
  }

  function nextLeaseId(surface) {
    leaseSeq += 1;
    return `${DEFAULT_LEASE_OWNER}-${surface}-${leaseSeq}`;
  }

  function buildRestorePatch(entry) {
    // #19 B4 + #109 v3-A2: Release payload contains ONLY lease identity + releaseLease:true + persist:false + monotonic fence.
    // Never include preLeaseState fields (visible/opacity) so peers fall back cleanly to durable config.
    return forceEphemeralPatch({
      leaseId: entry.leaseId,
      leaseOwner: entry.leaseOwner,
      releaseLease: true,
      fence: nextFence()
    });
  }

  function buildRestoreEffect(entry, reason) {
    const restorePatch = buildRestorePatch(entry);
    return {
      restorePatch,
      restoreEffect: {
        type: "surface_patch",
        surface: entry.surface,
        patch: structuredClone(restorePatch),
        reason,
        isRestore: true,
        leaseId: entry.leaseId,
        preLeaseState: structuredClone(entry.preLeaseState)
      }
    };
  }

  function getLease(surface) {
    assertSurface(surface);
    const entry = leases.get(surface);
    return entry ? structuredClone(entry) : null;
  }

  function hasActiveLease(surface) {
    assertSurface(surface);
    const entry = leases.get(surface);
    return Boolean(entry && entry.active);
  }

  function hasPendingRelease(surface) {
    assertSurface(surface);
    const entry = leases.get(surface);
    return Boolean(entry && entry.releasePending);
  }

  function getActiveLeases() {
    const result = [];
    for (const surface of SURFACES) {
      const entry = leases.get(surface);
      if (entry && entry.active) {
        result.push(structuredClone(entry));
      }
    }
    return result;
  }

  function getPendingReleases() {
    const result = [];
    for (const surface of SURFACES) {
      const entry = leases.get(surface);
      if (entry && entry.releasePending) {
        const { restorePatch, restoreEffect } = buildRestoreEffect(entry, entry.releaseReason || "retry_release");
        result.push({
          surface,
          lease: structuredClone(entry),
          restorePatch,
          restoreEffect
        });
      }
    }
    return result;
  }

  function getSnapshot() {
    const snap = {};
    for (const surface of SURFACES) {
      const entry = leases.get(surface);
      snap[surface] = entry ? structuredClone(entry) : null;
    }
    return snap;
  }

  function acquireLease({
    surface,
    reason,
    preLeaseState = null,
    patch = {},
    nowMs = 0,
    ttlMs = null,
    leaseId = null,
    leaseOwner = DEFAULT_LEASE_OWNER
  }) {
    assertSurface(surface);
    const existing = leases.get(surface);
    const validTtl = typeof ttlMs === "number" && ttlMs > 0 ? ttlMs : null;
    const nextExpiresAt = validTtl !== null ? nowMs + validTtl : null;

    if (existing && (existing.active || existing.releasePending)) {
      const effectiveTtl = validTtl ?? existing.leaseTtlMs ?? null;
      // Fix A-02: When lease is already active (not releasePending) and desired patch state fields
      // are unchanged, do NOT mutate updatedAt or re-emit redundant applyEffect on every 600ms poll.
      // Heartbeat renewal is handled cleanly by renewLease() before TTL expiry.
      if (existing.active && !existing.releasePending && patchStateEqual(existing.appliedPatch, patch)) {
        return {
          acquired: false,
          reentered: true,
          unchanged: true,
          surface,
          lease: structuredClone(existing),
          applyEffect: null
        };
      }
      const appliedPatch = forceEphemeralPatch({
        ...patch,
        leaseId: existing.leaseId,
        leaseOwner: existing.leaseOwner,
        fence: nextFence(),
        ...(effectiveTtl !== null ? { leaseTtlMs: effectiveTtl } : {})
      });
      const updated = {
        ...existing,
        active: true,
        releasePending: false,
        releaseReason: null,
        reason: reason ?? existing.reason,
        appliedPatch,
        updatedAt: nowMs,
        leaseTtlMs: effectiveTtl,
        expiresAt: nextExpiresAt ?? (effectiveTtl !== null ? nowMs + effectiveTtl : existing.expiresAt),
        reentryCount: existing.reentryCount + 1
      };
      leases.set(surface, updated);
      return {
        acquired: false,
        reentered: true,
        unchanged: false,
        surface,
        lease: structuredClone(updated),
        applyEffect: {
          type: "surface_patch",
          surface,
          patch: structuredClone(appliedPatch),
          reason: updated.reason,
          leaseId: updated.leaseId
        }
      };
    }

    const assignedLeaseId = typeof leaseId === "string" && leaseId.trim() ? leaseId.trim() : nextLeaseId(surface);
    const assignedOwner = typeof leaseOwner === "string" && leaseOwner.trim() ? leaseOwner.trim() : DEFAULT_LEASE_OWNER;
    const appliedPatch = forceEphemeralPatch({
      ...patch,
      leaseId: assignedLeaseId,
      leaseOwner: assignedOwner,
      fence: nextFence(),
      ...(validTtl !== null ? { leaseTtlMs: validTtl } : {})
    });

    const created = {
      active: true,
      releasePending: false,
      releaseReason: null,
      releaseAttempts: 0,
      surface,
      leaseId: assignedLeaseId,
      leaseOwner: assignedOwner,
      leaseTtlMs: validTtl,
      reason: reason ?? "ephemeral_lease",
      preLeaseState: sanitizePreLeaseState(preLeaseState),
      appliedPatch,
      acquiredAt: nowMs,
      updatedAt: nowMs,
      expiresAt: nextExpiresAt,
      reentryCount: 0
    };
    leases.set(surface, created);

    return {
      acquired: true,
      reentered: false,
      surface,
      lease: structuredClone(created),
      applyEffect: {
        type: "surface_patch",
        surface,
        patch: structuredClone(appliedPatch),
        reason: created.reason,
        leaseId: created.leaseId
      }
    };
  }

  function renewLease(surface, nowMs = 0, ttlMs = 5000) {
    assertSurface(surface);
    const existing = leases.get(surface);
    if (!existing || !existing.active || existing.releasePending) {
      return { renewed: false, surface, lease: null, renewEffect: null };
    }
    const effectiveTtl = typeof ttlMs === "number" && ttlMs > 0 ? ttlMs : (existing.leaseTtlMs || 5000);
    const renewPatch = forceEphemeralPatch({
      ...existing.appliedPatch,
      leaseId: existing.leaseId,
      leaseOwner: existing.leaseOwner,
      leaseTtlMs: effectiveTtl,
      fence: nextFence()
    });
    const updated = {
      ...existing,
      appliedPatch: renewPatch,
      leaseTtlMs: effectiveTtl,
      updatedAt: nowMs,
      expiresAt: nowMs + effectiveTtl
    };
    leases.set(surface, updated);
    return {
      renewed: true,
      surface,
      lease: structuredClone(updated),
      renewEffect: {
        type: "surface_patch",
        surface,
        patch: structuredClone(renewPatch),
        reason: "lease_heartbeat_renew",
        leaseId: updated.leaseId,
        isHeartbeat: true
      }
    };
  }

  function markReleasePending(surface, reason = "release", nowMs = 0) {
    assertSurface(surface);
    const existing = leases.get(surface);
    if (!existing) {
      return {
        pending: false,
        surface,
        leaseId: null,
        lease: null,
        preLeaseState: null,
        restorePatch: null,
        restoreEffect: null
      };
    }

    const updated = {
      ...existing,
      active: false,
      releasePending: true,
      releaseReason: reason || existing.releaseReason || "release",
      releaseAttempts: (existing.releaseAttempts || 0) + 1,
      updatedAt: nowMs
    };
    leases.set(surface, updated);
    const { restorePatch, restoreEffect } = buildRestoreEffect(updated, updated.releaseReason);

    return {
      pending: true,
      surface,
      leaseId: updated.leaseId,
      lease: structuredClone(updated),
      preLeaseState: structuredClone(updated.preLeaseState),
      restorePatch,
      restoreEffect
    };
  }

  function commitRelease(surface, leaseId = null) {
    assertSurface(surface);
    const existing = leases.get(surface);
    if (!existing) {
      return { committed: false, surface, previousLease: null };
    }
    if (leaseId && existing.leaseId !== leaseId) {
      return { committed: false, surface, previousLease: null };
    }
    if (existing.active && !existing.releasePending) {
      return { committed: false, surface, previousLease: null };
    }
    leases.set(surface, null);
    return {
      committed: true,
      surface,
      previousLease: structuredClone(existing)
    };
  }

  function markAllReleasesPending(reason = "release_all", nowMs = 0) {
    const releases = [];
    const restoreEffects = [];
    for (const surface of SURFACES) {
      const existing = leases.get(surface);
      if (existing && (existing.active || existing.releasePending)) {
        const res = markReleasePending(surface, reason, nowMs);
        if (res.pending) {
          releases.push(res);
          restoreEffects.push(res.restoreEffect);
        }
      }
    }
    return {
      pendingCount: releases.length,
      releases,
      restoreEffects
    };
  }

  function releaseLease(surface, reason = "release") {
    assertSurface(surface);
    const existing = leases.get(surface);
    if (!existing || (!existing.active && !existing.releasePending)) {
      return {
        released: false,
        surface,
        previousLease: null,
        restorePatch: null,
        restoreEffect: null
      };
    }

    leases.set(surface, null);
    const { restorePatch, restoreEffect } = buildRestoreEffect(existing, reason);

    return {
      released: true,
      surface,
      previousLease: structuredClone(existing),
      restorePatch,
      restoreEffect
    };
  }

  function releaseAllLeases(reason = "release_all") {
    const releases = [];
    const restoreEffects = [];

    for (const surface of SURFACES) {
      const res = releaseLease(surface, reason);
      if (res.released) {
        releases.push(res);
        restoreEffects.push(res.restoreEffect);
      }
    }

    return {
      releasedCount: releases.length,
      releases,
      restoreEffects
    };
  }

  function findExpiredLeases(nowMs) {
    const expired = [];
    for (const surface of SURFACES) {
      const entry = leases.get(surface);
      if (entry && entry.active && entry.expiresAt !== null && nowMs >= entry.expiresAt) {
        expired.push(surface);
      }
    }
    return expired;
  }

  return {
    bootId,
    nextFence,
    getLease,
    hasActiveLease,
    hasPendingRelease,
    getActiveLeases,
    getPendingReleases,
    getSnapshot,
    acquireLease,
    renewLease,
    markReleasePending,
    commitRelease,
    markAllReleasesPending,
    releaseLease,
    releaseAllLeases,
    findExpiredLeases
  };
}
