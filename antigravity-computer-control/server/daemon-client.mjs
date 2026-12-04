import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { REPO_ROOT } from "../kernel/spec-loader.mjs";
import { createMockDaemon } from "./mock-daemon.mjs";

function statBinaryStamp(binaryPath) {
  try {
    const st = fs.statSync(binaryPath);
    return { mtimeMs: Math.round(st.mtimeMs), size: st.size };
  } catch {
    return null;
  }
}

/**
 * Persistent Native Rust Daemon RPC Client.
 *
 * Security & Reliability Contracts (inherited from Codex Levity.cs):
 * - Spawns private child bin/cua-engine.exe --parent-pid <pid> (zero PowerShell wrapper overhead).
 * - Never auto-retries a mutating request after bytes have been written to the pipe!
 * - On daemon crash/disconnect, rejects all in-flight promises cleanly so the caller must re-observe.
 * - Tracks binary mtime/size stamp so runtime can cleanly restart cua-engine.exe at idle when upgraded (#19 C3).
 */
export class NativeDaemonClient {
  constructor(options = {}) {
    this.dryRun = Boolean(options.dryRun || process.env.AGY_CUA_DRY_RUN === "1");
    this.binaryPath =
      options.binaryPath ||
      process.env.AGY_CUA_ENGINE_BIN ||
      path.join(REPO_ROOT, "bin", "cua-engine.exe");
    this.journalPath = options.journalPath || process.env.AGY_CUA_JOURNAL_PATH || null;
    this.extraInfo = options.extraInfo || process.env.AGY_CUA_EXTRA_INFO || null;
    this.child = null;
    this.rl = null;
    this.nextId = 1;
    this.pending = new Map();
    this.binaryStamp = null;
    this.restartCount = 0;
    this.mock = this.dryRun ? createMockDaemon(options.mockInitial || {}) : null;
  }

  get pid() {
    return this.child?.pid || null;
  }

  isRunning() {
    return Boolean(this.child && !this.child.killed && this.child.exitCode === null);
  }

  isBinaryChanged() {
    if (this.dryRun || !this.binaryStamp) return false;
    const cur = statBinaryStamp(this.binaryPath);
    if (!cur) return false;
    return cur.mtimeMs !== this.binaryStamp.mtimeMs || cur.size !== this.binaryStamp.size;
  }

  _ensureStarted() {
    if (this.dryRun) return;
    if (this.isRunning()) return;

    if (!fs.existsSync(this.binaryPath)) {
      throw new Error(
        `原生守护进程不存在：${this.binaryPath}。请先编译 daemon-rs 或设置 AGY_CUA_DRY_RUN=1 运行仿真模式`
      );
    }

    this.binaryStamp = statBinaryStamp(this.binaryPath);
    const childEnv = this.journalPath
      ? { ...process.env, AGY_CUA_JOURNAL_PATH: this.journalPath }
      : process.env;

    const args = ["--parent-pid", String(process.pid)];
    if (this.extraInfo) {
      args.push("--extra-info", String(this.extraInfo));
    }

    const child = spawn(this.binaryPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: childEnv,
    });
    this.child = child;

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;

    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg.result);
      else entry.reject(new Error(msg.error || "守护进程返回未知错误"));
    });

    const failAll = (reason) => {
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
      if (this.child === child) {
        this.child = null;
        this.rl = null;
      }
    };

    child.on("exit", (code, sig) => {
      failAll(`cua-engine.exe 已退出 (code=${code}, signal=${sig})；禁止自动重放未确认操作，请重新观测`);
    });
    child.on("error", (err) => {
      failAll(`cua-engine.exe 启动/通信错误: ${err.message}`);
    });
  }

  async request(method, params = {}, timeoutMs = 20000) {
    if (this.dryRun) {
      return this.mock.request(method, params);
    }
    this._ensureStarted();
    const id = this.nextId++;
    const payload = `${JSON.stringify({ id, method, params })}\n`;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`守护进程调用 ${method} 超时 (${timeoutMs}ms)；为防重复点击不自动重发，请重新观测`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(payload, "utf8");
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(`写入守护进程管道失败: ${err.message}`));
      }
    });
  }

  /**
   * Cleanly shut down the running child so the next RPC spawns the upgraded binary (#19 C3).
   * Must only be called when runtime is idle (no held inputs, no pending RPCs).
   */
  async restartForUpgrade() {
    if (this.dryRun) return false;
    if (!this.isRunning() || this.pending.size > 0) return false;
    await this.close();
    this.restartCount += 1;
    this._ensureStarted();
    return true;
  }

  async close() {
    if (this.dryRun) return;
    if (!this.child) return;
    const child = this.child;
    const exitWait =
      child.exitCode === null
        ? new Promise((resolve) => {
            const t = setTimeout(resolve, 800);
            child.once("exit", () => {
              clearTimeout(t);
              resolve();
            });
          })
        : Promise.resolve();
    try {
      await this.request("shutdown", {}, 2000);
    } catch {}
    try {
      this.rl?.close();
      child.stdin?.end();
      if (child.exitCode === null) child.kill();
    } catch {}
    await exitWait;
    this.child = null;
    this.rl = null;
  }
}
