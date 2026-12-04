import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildTheatricalScene,
  capLineDisplay,
  fastDiffLines,
  shouldIgnorePath,
} from '../server/stage-director.mjs';
import {
  clearTranscriptStreamCache,
  readTranscriptStream,
  redactSecrets,
  resolveAllowedMedia,
  TOKEN_HEADER_NAMES,
  unwrapTranscriptArg,
} from '../server/transcript-stream.mjs';
import {
  MAX_SSE_CLIENTS,
  buildStatusPayload,
  createExtPrefsStore,
  createPresenceTracker,
  listCustomBundles,
  readBuildInfo,
  readJsonWithCorruptBackup,
  resolveCustomBundleAsset,
  startLoopbackBridge,
  writeJsonAtomic,
} from '../server/host-runtime.mjs';
import {
  isSensitivePath,
  pruneCacheDir,
} from '../server/privacy-hygiene.mjs';
import {
  createSubagentRelayController,
  discoverSubagents,
  loadRelaySpec,
  validateRelayConfig,
} from '../server/subagent-relay.mjs';
import { withFileLock } from '../hooks/capture.mjs';
import { cleanupLiveCanvasDataDir } from '../tools/cleanup-cache.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function walkFiles(dir, predicate = () => true) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === '.git' || ent.name === 'node_modules') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

function runCaptureHook(payload, env) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.join(ROOT, 'hooks', 'capture.mjs')],
      { env: { ...process.env, ...env }, timeout: 10_000 },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`capture.mjs failed: ${err.message}\nstderr: ${stderr}`));
          return;
        }
        resolve({ stdout, stderr });
      }
    );
    child.stdin.end(JSON.stringify(payload));
  });
}

test('all JavaScript/ESM files pass node --check syntax validation', () => {
  const jsFiles = walkFiles(ROOT, (f) => /\.(m?js)$/i.test(f));
  assert.ok(jsFiles.length >= 10, `expected >= 10 JS files, found ${jsFiles.length}`);
  for (const file of jsFiles) {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  }
});

test('plugin, sidecar, hook, package, and extension manifests are schema-compliant', () => {
  const ALLOWED_PLUGIN_KEYS = new Set([
    'name',
    'displayName',
    'description',
    'version',
    'logo',
    'author',
    'homepage',
    'repository',
    'suggestedPrompts',
    'disabled',
  ]);

  const plugin = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  assert.equal(plugin.name, 'live-canvas');
  for (const key of Object.keys(plugin)) {
    assert.ok(ALLOWED_PLUGIN_KEYS.has(key), `unexpected top-level key in plugin.json: ${key}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, plugin.logo)), `missing logo: ${plugin.logo}`);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'Apache-2.0');
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0, 'must have zero runtime dependencies');

  const hooks = JSON.parse(fs.readFileSync(path.join(ROOT, 'hooks.json'), 'utf8'));
  assert.ok(hooks['live-canvas-capture']?.SessionStart, 'hooks.json must register SessionStart');
  assert.ok(hooks['live-canvas-capture']?.PostToolUse, 'hooks.json must register PostToolUse');
  assert.ok(hooks['live-canvas-capture']?.PreInvocation, 'hooks.json must register PreInvocation');
  assert.ok(hooks['live-canvas-capture']?.Stop, 'hooks.json must register Stop');
  assert.equal(hooks['live-canvas-capture']?.PreToolUse, undefined, 'hooks.json must not register wildcard PreToolUse');

  const sidecar = JSON.parse(fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'sidecar.json'), 'utf8'));
  assert.equal(sidecar.command, 'node');
  assert.equal(sidecar.has_web_ui, true);
  assert.ok(fs.existsSync(path.join(ROOT, 'sidecars', 'canvas', sidecar.args[0])));

  const extDir = path.join(ROOT, 'extensions', 'pet-stage-fx');
  const ext = JSON.parse(fs.readFileSync(path.join(extDir, 'extension.json'), 'utf8'));
  assert.equal(ext.id, 'pet-stage-fx');
  for (const rel of [...(ext.styles || []), ...(ext.scripts || [])]) {
    assert.ok(!rel.includes('..') && !rel.startsWith('/'), `unsafe extension path: ${rel}`);
    assert.ok(fs.existsSync(path.join(extDir, rel)), `missing extension asset: ${rel}`);
  }
});

test('strict zero-coupling guard: parent plugin never references pet-stage-fx or specific pets', () => {
  const parentTargets = [
    path.join(ROOT, 'sidecars'),
    path.join(ROOT, 'hooks'),
    path.join(ROOT, 'server'),
    path.join(ROOT, 'skills'),
  ];
  const forbidden = /\b(pet-stage-fx|codespider|petStage|whale|spider|angel|skeleton|odm)\b/i;

  for (const dir of parentTargets) {
    for (const file of walkFiles(dir)) {
      const content = fs.readFileSync(file, 'utf8');
      const match = content.match(forbidden);
      assert.equal(
        match,
        null,
        `Zero-coupling violation in ${path.relative(ROOT, file)}: matched "${match?.[0]}"`
      );
    }
  }
});

test('privacy hygiene guard: no hardcoded local machine paths or credentials in repo', () => {
  const textExt = /\.(mjs|js|json|md|html|css|yml|yaml|svg)$/i;
  const selfPath = path.resolve(ROOT, 'tests', 'smoke.test.mjs');
  const forbiddenPatterns = [
    /[A-Za-z]:\\Users\\[^\\/\s]+\\/i,
    /\/Users\/[a-z0-9._-]+\/\.gemini/i,
    /OneDrive\\Desktop/i,
    /\bgh[opsu]_[A-Za-z0-9]{20,}\b/,
    /\bAIza[0-9A-Za-z_-]{20,}\b/,
  ];

  for (const file of walkFiles(ROOT, (f) => textExt.test(f))) {
    if (path.resolve(file) === selfPath) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const re of forbiddenPatterns) {
      const match = content.match(re);
      assert.equal(
        match,
        null,
        `Privacy guard triggered in ${path.relative(ROOT, file)}: matched ${re}`
      );
    }
  }
});

test('stage-director computes accurate diffs, bounded line caps, and ignore filters', () => {
  assert.equal(shouldIgnorePath('/repo/package-lock.json'), true);
  assert.equal(shouldIgnorePath('/repo/src/index.ts'), false);

  const longLine = 'a'.repeat(160);
  const capped = capLineDisplay(longLine, 60, 0);
  assert.ok(capped.length <= 60 && capped.endsWith('…'));

  const diff = fastDiffLines(['const a = 1;', 'const b = 2;'], ['const a = 1;', 'const b = 42;', 'export { a, b };']);
  assert.ok(diff.some((op) => op.type === 'del' && op.text === 'const b = 2;'));
  assert.ok(diff.some((op) => op.type === 'add' && op.text === 'const b = 42;'));

  const scene = buildTheatricalScene({
    absolutePath: '/workspace/demo/app.ts',
    workspacePaths: ['/workspace/demo'],
    toolName: 'edit_file',
    beforeText: 'export const x = 1;\nexport const y = 2;\n',
    afterText: 'export const x = 1;\nexport const y = 99;\n',
    stepIdx: 1,
    conversationId: 'conv-test',
  });
  assert.ok(scene, 'expected non-null theatrical scene');
  assert.equal(scene.file, 'app.ts');
  assert.deepEqual(scene.stats, { added: 1, removed: 1, distilled: false });
  assert.ok(Array.isArray(scene.beforeLines) && scene.beforeLines.includes('export const y = 2;'));
  assert.ok(Array.isArray(scene.afterLines) && scene.afterLines.includes('export const y = 99;'));
});

test('hooks/capture.mjs handles full lifecycle and 6-way parallel tool calls without corruption', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-test-'));
  const dataDir = path.join(tmpBase, 'plugin_data');
  const workDir = path.join(tmpBase, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const convId = '11111111-2222-3333-4444-555555555555';
  const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

  try {
    // Prepare sample workspace files
    const readFile = path.join(workDir, 'alpha.js');
    const editFile = path.join(workDir, 'beta.js');
    const writeFile = path.join(workDir, 'gamma.js');
    fs.writeFileSync(readFile, 'export const alpha = 1;\nexport const ready = true;\n', 'utf8');
    fs.writeFileSync(editFile, 'export function greet() {\n  return "hello live-canvas";\n}\n', 'utf8');
    fs.writeFileSync(writeFile, 'export const created = [1, 2, 3];\n', 'utf8');

    // 1. PreInvocation
    const pre = await runCaptureHook(
      { hookEventName: 'PreInvocation', conversationId: convId, invocationNum: 1, lastUserInput: 'Test live canvas' },
      env
    );
    assert.equal(pre.stdout.trim(), '{}');

    const stateAfterPre = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(stateAfterPre[convId]?.status, 'running');
    assert.equal(stateAfterPre[convId]?.activity?.phase, 'thinking');

    // 2. 6-way parallel PostToolUse calls (mix of read, edit, write, command, search, web)
    const parallelPayloads = [
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 1,
        toolCall: { name: 'read_file', args: { Path: readFile } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 2,
        toolCall: {
          name: 'edit_file',
          args: {
            Path: editFile,
            Target: 'return "hello";',
            Replacement: 'return "hello live-canvas";',
          },
        },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 3,
        toolCall: { name: 'write_file', args: { Path: writeFile, Content: 'export const created = [1, 2, 3];\n' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 4,
        toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 5,
        toolCall: { name: 'grep_search', args: { Query: 'LiveCanvasHost' } },
      },
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 6,
        toolCall: { name: 'search_web', args: { query: 'antigravity sidecar plugin' } },
      },
    ];

    const results = await Promise.all(parallelPayloads.map((p) => runCaptureHook(p, env)));
    for (const r of results) {
      assert.equal(r.stdout.trim(), '{}');
    }

    const scenesPath = path.join(dataDir, 'scenes.jsonl');
    assert.ok(fs.existsSync(scenesPath), 'scenes.jsonl should be created');
    const lines = fs
      .readFileSync(scenesPath, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    assert.equal(lines.length, 3, `expected 3 captured scenes (1 inspect + 2 edits), got ${lines.length}`);

    const scenes = lines.map((l) => JSON.parse(l));
    const seqSet = new Set(scenes.map((s) => s.seq));
    assert.equal(seqSet.size, 3, 'all captured scene seq numbers must be unique under concurrency');
    assert.ok(scenes.some((s) => s.sceneType === 'inspect' && s.file === 'alpha.js'));
    assert.ok(scenes.some((s) => s.sceneType === 'edit' && s.file === 'beta.js'));
    assert.ok(scenes.some((s) => s.sceneType === 'edit' && s.file === 'gamma.js'));

    // 3. Stop
    await runCaptureHook({ hookEventName: 'Stop', conversationId: convId }, env);
    const stateAfterStop = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(stateAfterStop[convId]?.status, 'stopped');
    assert.equal(stateAfterStop[convId]?.activity, null);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('hooks/capture.mjs never misattributes a USER_INPUT root conversation to its own child subagent', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-root-test-'));
  const brainDir = path.join(tmpBase, 'brain');
  const dataDir = path.join(tmpBase, 'plugin_data', 'live-canvas');
  const rootConv = 'aaaaaaaa-1111-2222-3333-444444444444';
  const childConv = 'bbbbbbbb-5555-6666-7777-888888888888';

  try {
    // Root user conversation with USER_INPUT on L1 AND a child subagent reply inside messages/
    const rootLogs = path.join(brainDir, rootConv, '.system_generated', 'logs');
    const rootMsgs = path.join(brainDir, rootConv, '.system_generated', 'messages');
    fs.mkdirSync(rootLogs, { recursive: true });
    fs.mkdirSync(rootMsgs, { recursive: true });
    const rootTranscript = path.join(rootLogs, 'transcript.jsonl');
    fs.writeFileSync(
      rootTranscript,
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: '<USER_REQUEST>hello</USER_REQUEST>' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(rootMsgs, '001.json'),
      JSON.stringify({ id: 'm1', recipient: rootConv, sender: childConv }),
      'utf8'
    );

    // Child subagent conversation with SYSTEM_MESSAGE sender=rootConv on L1
    const childLogs = path.join(brainDir, childConv, '.system_generated', 'logs');
    fs.mkdirSync(childLogs, { recursive: true });
    const childTranscript = path.join(childLogs, 'transcript.jsonl');
    fs.writeFileSync(
      childTranscript,
      JSON.stringify({ step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', content: `[Message] sender=${rootConv}` }) + '\n',
      'utf8'
    );

    const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

    await runCaptureHook(
      { hookEventName: 'PreInvocation', conversationId: rootConv, transcriptPath: rootTranscript, invocationNum: 1 },
      env
    );
    await runCaptureHook(
      { hookEventName: 'PostToolUse', conversationId: childConv, transcriptPath: childTranscript, toolCall: { name: 'grep_search', args: { Query: 'test' } } },
      env
    );

    const states = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(states[childConv], undefined, 'child subagent must NOT become a root key in turn_state.json');
    assert.equal(states[rootConv]?.status, 'running', 'root user conversation must retain authoritative turn_state key');
    assert.equal(states[rootConv]?.lastConvId, childConv, 'child subagent activity should roll up into root conversation');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('hooks/capture.mjs preserves literal $&/$1 in edit diffs, formats call_mcp_tool, ignores blank inspect files, and aligns phases with gemini-neon', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-reg-test-'));
  const dataDir = path.join(tmpBase, 'plugin_data');
  const workDir = path.join(tmpBase, 'workspace');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workDir, { recursive: true });

  const convId = 'cccccccc-1111-2222-3333-444444444444';
  const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

  try {
    // 1. Literal $& and $1 in Target must NOT be expanded by String.prototype.replace
    const regexFile = path.join(workDir, 'escape.js');
    fs.writeFileSync(regexFile, 'export const out = src.replace(/a/g, "fixed");\n', 'utf8');
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 1,
        toolCall: {
          name: 'edit_file',
          args: {
            Path: regexFile,
            Target: 'src.replace(/a/g, "$&-$1-$$")',
            Replacement: 'src.replace(/a/g, "fixed")',
          },
        },
      },
      env
    );

    // 2. Blank-only file read_file must NOT produce a noisy empty inspect scene
    const blankFile = path.join(workDir, 'blank.txt');
    fs.writeFileSync(blankFile, '   \n\t\n  \n', 'utf8');
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        workspacePaths: [workDir],
        stepIdx: 2,
        toolCall: { name: 'read_file', args: { Path: blankFile } },
      },
      env
    );

    // 3. call_mcp_tool should emit clean mcp phase + readable server/tool label
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: convId,
        cwd: workDir,
        stepIdx: 3,
        toolCall: {
          name: 'call_mcp_tool',
          args: { ServerName: 'chrome-devtools', ToolName: 'take_snapshot' },
        },
      },
      env
    );

    const scenes = fs
      .readFileSync(path.join(dataDir, 'scenes.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    assert.equal(scenes.length, 1, 'blank inspect file must be ignored, leaving only the edit scene');
    assert.ok(
      scenes[0].beforeLines.some((l) => l.includes('"$&-$1-$$"')),
      `expected literal $&/$1/$$ preserved in beforeLines, got: ${JSON.stringify(scenes[0].beforeLines)}`
    );

    const ts = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(ts[convId]?.activity?.phase, 'mcp');
    assert.ok(ts[convId]?.activity?.label?.includes('chrome-devtools/take_sn'));

    // 4. Phase contract check: every phase checked in gemini-neon.js & spider.js must be emitted by capture.mjs or transcript-stream.mjs
    const captureSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'capture.mjs'), 'utf8');
    const txSrc = fs.readFileSync(path.join(ROOT, 'server', 'transcript-stream.mjs'), 'utf8');
    const emittedPhases = new Set([
      ...[...captureSrc.matchAll(/phase:\s*'([a-z]+)'/g)].map((m) => m[1]),
      ...[...txSrc.matchAll(/phase:\s*'([a-z]+)'/g)].map((m) => m[1]),
    ]);
    for (const petFile of ['gemini-neon.js', 'sprite-hero.js', 'spider.js']) {
      const petSrc = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'pets', petFile), 'utf8');
      const checkedPhases = [...petSrc.matchAll(/activityPhase\s*===\s*'([a-z]+)'/g)].map((m) => m[1]);
      assert.ok(checkedPhases.length >= 4, `expected ${petFile} to inspect activityPhase`);
      for (const p of checkedPhases) {
        assert.ok(emittedPhases.has(p), `${petFile} checks unknown phase "${p}" not emitted by hooks/capture.mjs or server/transcript-stream.mjs`);
      }
    }

    // 5. Default flagship Art Class + 5-Class × 22-Object taxonomy contract
    const extManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'extension.json'), 'utf8'));
    const petScripts = (extManifest.scripts || []).filter((s) => s.startsWith('pets/'));
    assert.equal(petScripts[0], 'pets/gemini-neon.js', 'gemini-neon engine must be first pet script in extension.json');
    assert.ok(petScripts.includes('pets/sprite-hero.js'), 'missing pets/sprite-hero.js');
    assert.ok(petScripts.includes('pets/spider.js'), 'missing pets/spider.js');
    assert.ok(petScripts.includes('pets/glyph-blueprint.js'), 'missing pets/glyph-blueprint.js');
    assert.ok(petScripts.includes('pets/fantasy-actor.js'), 'missing pets/fantasy-actor.js');
    assert.ok(petScripts.includes('pets/stylized-craft.js'), 'missing pets/stylized-craft.js');
    const extIndexSrc = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'index.js'), 'utf8');
    assert.match(extIndexSrc, /DEFAULT_PET_ID\s*=\s*'sprite-hero'/, 'index.js must default to sprite-hero');
    assert.match(extIndexSrc, /DEFAULT_VARIANT_ID\s*=\s*'gemini-neon'/, 'index.js must default variant to gemini-neon');
    assert.match(extIndexSrc, /STORAGE_VARIANT_KEY/, 'index.js must persist 2nd-level variants');
    const spiderSrc = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'pets', 'spider.js'), 'utf8');
    assert.match(spiderSrc, /id:\s*'arthropod'/, 'spider.js must register under canonical id arthropod');
    for (const vid of ['prism', 'carbon', 'centipede', 'walknet', 'limbo']) {
      assert.ok(spiderSrc.includes(`id: '${vid}'`), `spider.js missing 2nd-level arthropod variant "${vid}"`);
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('hooks/capture.mjs SessionStart returns injectSteps:[] and persists transcriptPath', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-session-test-'));
  const dataDir = path.join(tmpBase, 'plugin_data');
  const convId = 'dddddddd-1111-2222-3333-444444444444';
  const fakeTranscript = path.join(tmpBase, 'transcript.jsonl');
  fs.writeFileSync(fakeTranscript, '', 'utf8');
  const env = { PLUGIN_DATA: dataDir, PLUGIN_ROOT: ROOT };

  try {
    const res = await runCaptureHook(
      {
        hookEventName: 'SessionStart',
        conversationId: convId,
        transcriptPath: fakeTranscript,
        workspacePaths: [tmpBase],
      },
      env
    );
    assert.equal(res.stdout.trim(), '{"injectSteps":[]}');
    const states = JSON.parse(fs.readFileSync(path.join(dataDir, 'turn_state.json'), 'utf8'));
    assert.equal(states[convId]?.transcriptPath, fakeTranscript);
    assert.deepEqual(states[convId]?.workspacePaths, [tmpBase]);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('server/transcript-stream.mjs tails incrementally, tracks in-flight & background tasks, redacts secrets, and allowlists media', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-tx-test-'));
  const convId = 'eeeeeeee-1111-2222-3333-444444444444';
  const txPath = path.join(tmpBase, 'transcript.jsonl');
  const imgPath = path.join(tmpBase, 'preview.png');
  // Minimal valid 1x1 PNG bytes
  const pngBytes = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex'
  );
  fs.writeFileSync(imgPath, pngBytes);
  clearTranscriptStreamCache();

  try {
    // 1. Utility checks: unwrap & secret redaction
    assert.equal(unwrapTranscriptArg('"chrome-devtools"'), 'chrome-devtools');
    assert.deepEqual(unwrapTranscriptArg('[{"title":"Step A","status":"done"}]'), [{ title: 'Step A', status: 'done' }]);
    const fakePat = 'ghp' + '_1234567890abcdef123456';
    const scrubbed = redactSecrets(`token=${fakePat} Bearer secret_token_value_12345`);
    assert.ok(!scrubbed.includes(fakePat));
    assert.ok(!scrubbed.includes('secret_token_value_12345'));
    assert.equal(resolveAllowedMedia('../etc/passwd'), null);
    assert.equal(resolveAllowedMedia('deadbeefdeadbeef'), null);

    const nowIso = new Date().toISOString();
    // 2. Write initial transcript: USER_INPUT + PLANNER_RESPONSE with in-flight run_command + update_steps + read_file(png)
    const initialLines = [
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: nowIso, content: '<USER_REQUEST>Build & push</USER_REQUEST>' },
      {
        step_index: 1,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: nowIso,
        thinking: 'Checking tests and preview image before pushing the release.',
        tool_calls: [
          { name: 'update_steps', args: { steps: JSON.stringify([{ title: 'Run tests', status: 'in_progress' }, { title: 'Push release', status: 'pending' }]) } },
          { name: 'read_file', args: { Path: JSON.stringify(imgPath) } },
          { name: 'run_command', args: { CommandLine: '"git push origin main"', toolSummary: '"Push main to GitHub"' } },
        ],
      },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso, content: 'Created At: now\nOK' },
      { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: nowIso, content: 'Created At: now\nImage loaded' },
    ];
    fs.writeFileSync(txPath, initialLines.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf8');

    const snap1 = readTranscriptStream(convId, { transcriptPath: txPath, workspacePaths: [tmpBase] });
    assert.equal(snap1.inFlight.length, 1, 'unmatched run_command must appear in inFlight immediately');
    assert.equal(snap1.inFlight[0].tool, 'run_command');
    assert.equal(snap1.inFlight[0].background, false);
    assert.ok(snap1.thought?.text.includes('Checking tests'), 'should extract thinking headline');
    assert.equal(snap1.plan?.totalCount, 2);
    assert.ok(snap1.scenes.some((s) => s.sceneType === 'checklist'));
    const mediaScene = snap1.scenes.find((s) => s.sceneType === 'media');
    assert.ok(mediaScene?.mediaId, 'read_file PNG must emit allowlisted media scene');
    assert.equal(resolveAllowedMedia(mediaScene.mediaId)?.path, path.resolve(imgPath));
    assert.ok(snap1.scenes.some((s) => s.sceneType === 'terminal' && s.status === 'running'));

    // 3. Append backgrounded status=RUNNING for step 4
    const bgRunning = {
      step_index: 4,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'RUNNING',
      created_at: nowIso,
      content: `Created At: now\nTool is running as a background task with task id: ${convId}/task-4`,
    };
    fs.appendFileSync(txPath, JSON.stringify(bgRunning) + '\n', 'utf8');

    const snap2 = readTranscriptStream(convId, { transcriptPath: txPath, workspacePaths: [tmpBase] });
    assert.equal(snap2.inFlight.length, 1);
    assert.equal(snap2.inFlight[0].background, true, 'RUNNING step must stay tracked as background inFlight');

    // 4. Append SYSTEM_MESSAGE completion for task-4 (including a secret token that must be redacted!)
    const bgDone = {
      step_index: 5,
      source: 'SYSTEM',
      type: 'SYSTEM_MESSAGE',
      status: 'DONE',
      created_at: nowIso,
      content: `<SYSTEM_MESSAGE>\n[Message] sender=${convId}/task-4 content=Command exited with code 0.\nCommand output:\nPushed main\nBearer super_secret_token_999999\nCI green\n</SYSTEM_MESSAGE>`,
    };
    fs.appendFileSync(txPath, JSON.stringify(bgDone) + '\n', 'utf8');

    const snap3 = readTranscriptStream(convId, { transcriptPath: txPath, workspacePaths: [tmpBase] });
    assert.equal(snap3.inFlight.length, 0, 'completed background task must clear inFlight');
    const doneTerm = snap3.scenes.find((s) => s.txSeq === 503);
    assert.ok(doneTerm, 'background completion must emit deterministic txSeq=503 terminal scene');
    assert.equal(doneTerm.replaceKey, 'step-4', 'background completion must share replaceKey with running scene');
    assert.ok(doneTerm.afterLines.some((l) => l.includes('exit 0')));
    assert.ok(doneTerm.afterLines.every((l) => !l.includes('super_secret_token_999999')), 'output secrets must be redacted');
  } finally {
    clearTranscriptStreamCache();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('host-runtime presence tracker, ext-prefs store, custom bundles, and authenticated loopback bridge', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-bridge-'));
  const events = [];
  const presence = createPresenceTracker({
    ttlMs: 1600,
    onChange: (snap) => events.push(snap.canvasOpen),
  });
  const prefsStore = createExtPrefsStore(tmpBase);

  let bridge = null;
  try {
    // 1. Presence transitions: closed -> open -> leave -> closed
    assert.equal(presence.snapshot(1000).canvasOpen, false);
    const openSnap = presence.update({ viewId: 'v1', visible: true, conversationId: 'conv-a' }, 1000);
    assert.equal(openSnap.canvasOpen, true);
    assert.equal(openSnap.activeCount, 1);
    assert.equal(presence.snapshot(2800).canvasOpen, false, 'expired heartbeat must release canvasOpen');
    assert.deepEqual(events, [true, false]);

    // 2. Ext-prefs atomic persistence & deep merge + monotonic rev
    const empty = prefsStore.read('demo-ext');
    assert.equal(empty.rev, 0);
    const w1 = prefsStore.write('demo-ext', { selectedId: 'gemini-neon', variants: { demo: 'v1' } });
    assert.equal(w1.rev, 1);
    const w2 = prefsStore.write('demo-ext', { variants: { demo: 'v2' }, thoughtBubble: false });
    assert.equal(w2.rev, 2);
    assert.equal(w2.prefs.selectedId, 'gemini-neon');
    assert.equal(w2.prefs.variants.demo, 'v2');
    assert.equal(w2.prefs.thoughtBubble, false);

    // 3. Authenticated Loopback Bridge HTTP + 401 guard + SSE push
    bridge = startLoopbackBridge({
      dataDir: tmpBase,
      dispatch: ({ method, pathname, query, body }) => {
        if (pathname === '/api/presence') {
          const merged = { ...(query || {}), ...(body || {}) };
          if (method === 'POST') {
            const snap = presence.update({ viewId: merged.viewId || 'v2', visible: Boolean(merged.visible) });
            bridge.broadcast('presence', snap);
            return { status: 200, contentType: 'application/json', body: JSON.stringify(snap) };
          }
          return { status: 200, contentType: 'application/json', body: JSON.stringify(presence.snapshot()) };
        }
        if (pathname === '/api/ext-prefs') {
          const id = String(query?.id || body?.id || '');
          if (method === 'POST') {
            const rec = prefsStore.write(id, body?.patch || {});
            return { status: 200, contentType: 'application/json', body: JSON.stringify(rec) };
          }
          return { status: 200, contentType: 'application/json', body: JSON.stringify(prefsStore.read(id)) };
        }
        return null;
      },
    });
    const info = await bridge.ready;
    assert.ok(info.port > 0 && info.token.length === 64);
    assert.ok(fs.existsSync(path.join(tmpBase, 'bridge.json')));

    // Unauthorized request must be rejected with 401
    const unauth = await fetch(`${info.url}/api/presence`);
    assert.equal(unauth.status, 401);

    // Authorized POST presence + GET ext-prefs must succeed
    const postRes = await fetch(`${info.url}/api/presence`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-LC-Token': info.token },
      body: JSON.stringify({ viewId: 'v-http', visible: true }),
    });
    assert.equal(postRes.status, 200);
    const postJson = await postRes.json();
    assert.equal(postJson.canvasOpen, true);

    const prefsRes = await fetch(`${info.url}/api/ext-prefs?id=demo-ext&token=${info.token}`);
    assert.equal(prefsRes.status, 200);
    const prefsJson = await prefsRes.json();
    assert.equal(prefsJson.prefs.selectedId, 'gemini-neon');

    // 4. Custom bundle discovery + path traversal guard
    const bundleDir = path.join(tmpBase, 'custom-bundles', 'sample-bot');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'atlas.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(
      path.join(bundleDir, 'manifest.json'),
      JSON.stringify({ id: 'sample-bot', name: 'Sample Bot', atlas: 'atlas.png', rows: 11, cols: 8 })
    );
    const bundles = listCustomBundles(tmpBase);
    assert.equal(bundles.length, 1);
    assert.equal(bundles[0].id, 'sample-bot');
    assert.ok(resolveCustomBundleAsset(tmpBase, 'sample-bot', 'atlas.png'));
    assert.equal(resolveCustomBundleAsset(tmpBase, 'sample-bot', '../manifest.json'), null);
  } finally {
    if (bridge) await bridge.close();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('create-pet skill scripts validate and install Codex 1536x2288 custom atlas bundles', () => {
  const skillMd = path.join(ROOT, 'skills', 'create-pet', 'SKILL.md');
  const buildScript = path.join(ROOT, 'skills', 'create-pet', 'scripts', 'build_pet_atlas.py');
  const installScript = path.join(ROOT, 'skills', 'create-pet', 'scripts', 'install_pet_bundle.py');
  assert.ok(fs.existsSync(skillMd), 'missing skills/create-pet/SKILL.md');
  assert.ok(fs.existsSync(buildScript), 'missing build_pet_atlas.py');
  assert.ok(fs.existsSync(installScript), 'missing install_pet_bundle.py');

  // Verify extension companion assets and pure core modules exist
  const extDir = path.join(ROOT, 'extensions', 'pet-stage-fx');
  for (const f of [
    'desktop.html',
    'desktop.css',
    'desktop-stage.js',
    'sprite-pet.js',
    'core/display-policy.js',
    'core/asset-resolver.js',
    'core/engine-client.js',
  ]) {
    assert.ok(fs.existsSync(path.join(extDir, f)), `missing companion asset: ${f}`);
  }

  // Unit-test pure display-policy.js state machine directly in Node (zero DOM required)
  const policySrc = fs.readFileSync(path.join(extDir, 'core', 'display-policy.js'), 'utf8');
  new Function(policySrc)();
  const policy = globalThis.LiveCanvasPetPolicy;
  assert.ok(policy, 'LiveCanvasPetPolicy must register cleanly');
  const def = policy.normalizePrefs({});
  assert.equal(policy.resolveMode(def), 'both');
  assert.equal(policy.shouldShowCanvas(def), true);
  assert.equal(policy.shouldShowDesktop(def, { canvasOpen: true }), true);

  const canvasOnly = policy.normalizePrefs(policy.modeToPatch('canvas', def));
  assert.equal(policy.resolveMode(canvasOnly), 'canvas');
  assert.equal(policy.shouldShowCanvas(canvasOnly), true);
  assert.equal(policy.shouldShowDesktop(canvasOnly, { canvasOpen: false }), false);

  const desktopOnly = policy.normalizePrefs(policy.modeToPatch('desktop', def));
  assert.equal(policy.resolveMode(desktopOnly), 'desktop');
  assert.equal(policy.shouldShowCanvas(desktopOnly), false);
  assert.equal(policy.shouldShowDesktop(desktopOnly, { canvasOpen: true }), true);

  const autoHide = policy.normalizePrefs(policy.modeToPatch('auto', def));
  assert.equal(policy.resolveMode(autoHide), 'auto');
  assert.equal(policy.shouldShowDesktop(autoHide, { canvasOpen: true }), false);
  assert.equal(policy.shouldShowDesktop(autoHide, { canvasOpen: false }), true);

  const noneMode = policy.normalizePrefs(policy.modeToPatch('none', def));
  assert.equal(policy.resolveMode(noneMode), 'none');
  assert.equal(policy.shouldShowCanvas(noneMode), false);
  assert.equal(policy.shouldShowDesktop(noneMode, { canvasOpen: false }), false);

  // Legacy v1.6.0 pref key migration check
  const migrated = policy.normalizePrefs({ canvasPetEnabled: false, desktopPetEnabled: true, autoHideDesktopOnCanvas: false });
  assert.equal(policy.resolveMode(migrated), 'desktop');

  // Pure-Node zero-dependency 1536x2288 RGBA PNG atlas generator (8 cols x 11 rows, 192x208 cells)
  function buildSyntheticAtlasPng(width = 1536, height = 2288) {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      crcTable[n] = c >>> 0;
    }
    const crc32 = (buf) => {
      let c = 0xffffffff;
      for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
      return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type, data) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length, 0);
      const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(crc32(body), 0);
      return Buffer.concat([len, body, crc]);
    };
    const stride = width * 4 + 1;
    const raw = Buffer.alloc(stride * height);
    // Draw a centered opaque cyan sprite box inside every 192x208 cell across all 8x11 cells
    const cellW = 192;
    const cellH = 208;
    for (let r = 0; r < 11; r++) {
      for (let y = r * cellH + 48; y < r * cellH + 188; y++) {
        const rowOff = y * stride + 1;
        for (let c = 0; c < 8; c++) {
          for (let x = c * cellW + 46; x < c * cellW + 146; x++) {
            const p = rowOff + x * 4;
            raw[p] = 56;
            raw[p + 1] = 189;
            raw[p + 2] = 248;
            raw[p + 3] = 255;
          }
        }
      }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const idat = zlib.deflateSync(raw, { level: 1 });
    return Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }

  function detectPythonWithPillow() {
    if (process.env.LIVE_CANVAS_DISABLE_PIL_TEST === '1') return null;
    for (const py of ['python', 'python3']) {
      try {
        execFileSync(py, ['-c', 'import PIL'], { stdio: 'pipe', timeout: 5000 });
        return py;
      } catch {
        // try next executable
      }
    }
    return null;
  }

  // Generate 1536x2288 atlas with pure Node zlib; run real Python installer when Pillow is present, otherwise verify pure-Node bundle installation cleanly
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-atlas-'));
  try {
    const atlasPath = path.join(tmpBase, 'test_v2_atlas.png');
    const dataDir = path.join(tmpBase, 'plugin_data');
    const pngBuf = buildSyntheticAtlasPng(1536, 2288);
    fs.writeFileSync(atlasPath, pngBuf);
    assert.deepEqual([...pngBuf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(pngBuf.readUInt32BE(16), 1536);
    assert.equal(pngBuf.readUInt32BE(20), 2288);

    const pyCmd = detectPythonWithPillow();
    if (pyCmd) {
      const out = execFileSync(
        pyCmd,
        [
          installScript,
          '--atlas', atlasPath,
          '--id', 'smoke-sprite',
          '--name', 'Smoke Sprite',
          '--data-dir', dataDir,
        ],
        {
          encoding: 'utf8',
          stdio: 'pipe',
          env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        }
      );
      const parsed = JSON.parse(out);
      assert.equal(parsed.ok, true);
      assert.equal(parsed.validation.format, 'atlas-v2');
      assert.equal(parsed.validation.hasLookDirections, true);
    } else {
      const bundleDir = path.join(dataDir, 'custom-bundles', 'smoke-sprite');
      fs.mkdirSync(bundleDir, { recursive: true });
      fs.copyFileSync(atlasPath, path.join(bundleDir, 'atlas.png'));
      fs.writeFileSync(
        path.join(bundleDir, 'manifest.json'),
        JSON.stringify({
          id: 'smoke-sprite',
          name: 'Smoke Sprite',
          shortName: 'Smoke Sprite',
          accent: '#60a5fa',
          atlas: 'atlas.png',
          format: 'atlas-v2',
          cols: 8,
          rows: 11,
          cellWidth: 192,
          cellHeight: 208,
        }),
        'utf8'
      );
    }
    const installed = listCustomBundles(dataDir);
    assert.equal(installed.length, 1);
    assert.equal(installed[0].id, 'smoke-sprite');
    assert.equal(installed[0].format, 'atlas-v2');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('pet-stage-fx microkernel exhaustive BFS model checker, perch geometry sweep, and KG decoupling audit', async () => {
  const { runAllVerifications } = await import(
    pathToFileURL(path.join(ROOT, 'extensions', 'pet-stage-fx', 'tools', 'model-checker.mjs')).href
  );
  const res = runAllVerifications({ includeSimulations: false });
  assert.equal(res.specAudit.ok, true, `Spec parity failed: ${res.specAudit.errors.join('; ')}`);
  assert.equal(res.bfsAudit.ok, true, `BFS invariant/liveness violation: ${JSON.stringify(res.bfsAudit.violations)}`);
  assert.equal(res.bfsAudit.exhausted, true, 'BFS state space must be completely exhausted');
  assert.equal(res.bfsAudit.deadRules.length, 0, `Dead FSM rules detected: ${res.bfsAudit.deadRules.join(', ')}`);
  assert.equal(res.bfsAudit.livenessFailures, 0, 'Every reachable state must converge cleanly to idle/hidden');
  assert.equal(res.geometryAudit.ok, true, `Perch geometry violation: ${res.geometryAudit.failures.join('; ')}`);
  assert.equal(res.kgAudit.ok, true, `Knowledge graph red-line violation: ${res.kgAudit.errors.join('; ')}`);
  assert.equal(res.ok, true);
});

test('pet-stage-fx 5 Art Classes × 22 Living Objects VM Canvas2D render, PNG assets, legacy aliases, and Warrior L8 stair invariants', () => {
  const extDir = path.join(ROOT, 'extensions', 'pet-stage-fx');
  const extManifest = JSON.parse(fs.readFileSync(path.join(extDir, 'extension.json'), 'utf8'));

  // 1. Verify all 14 required transparent PNGs on disk (valid PNG magic header)
  const requiredPngs = [
    'assets/gemini-neon/neon_sideA_idle.png',
    'assets/gemini-neon/neon_work_cast.png',
    'assets/gemini-neon/neon_sideB_pensive.png',
    'assets/gemini-neon/neon_blackcat_idle.png',
    'assets/gemini-classic/gemini_sideA_idle.png',
    'assets/gemini-classic/gemini_work_cast.png',
    'assets/gemini-classic/gemini_sideB_pensive.png',
    'assets/gemini-classic/gemini_blackcat_idle.png',
    'assets/warrior/warrior_idle.png',
    'assets/warrior/warrior_strike.png',
    'assets/warrior/warrior_sprint.png',
    'assets/warrior/warrior_climb.png',
    'assets/warrior/warrior_guard.png',
    'assets/warrior/warrior_leap.png',
  ];
  for (const rel of requiredPngs) {
    const full = path.join(extDir, rel);
    assert.ok(fs.existsSync(full), `Missing PNG asset: ${rel}`);
    const head = fs.readFileSync(full).subarray(0, 4);
    assert.deepEqual([...head], [0x89, 0x50, 0x4e, 0x47], `Invalid PNG header for ${rel}`);
  }

  // 2. Load registry + all pet scripts in isolated Node VM with realistic Image & Canvas2D mock
  class MockImage {
    constructor() {
      this.complete = false;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this._src = '';
    }
    set src(val) {
      this._src = val;
      this.complete = true;
      this.naturalWidth = 384;
      this.naturalHeight = 384;
      if (typeof this.onload === 'function') this.onload();
    }
    get src() { return this._src; }
  }

  let drawCalls = 0;
  function makeMockCtx() {
    const grad = { addColorStop() {} };
    const noop = () => { drawCalls += 1; };
    return {
      save: noop, restore: noop, translate: noop, rotate: noop, scale: noop,
      beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
      quadraticCurveTo: noop, bezierCurveTo: noop, arc: noop, ellipse: noop,
      rect: noop, roundRect: noop, clip: noop,
      fill: noop, stroke: noop, fillRect: noop, strokeRect: noop, clearRect: noop,
      fillText: noop, drawImage: noop, setLineDash: noop,
      measureText: (txt) => ({ width: String(txt || '').length * 6 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      globalAlpha: 1,
      fillStyle: '#fff',
      strokeStyle: '#fff',
      lineWidth: 1,
      lineCap: 'round',
      lineJoin: 'round',
      font: '10px monospace',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      shadowColor: 'transparent',
      shadowBlur: 0,
      shadowOffsetY: 0,
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    };
  }

  const sandbox = {
    console, Math, Date, Number, String, Boolean, Array, Object, Set, Map, JSON,
    Image: MockImage,
    window: {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const vmCtx = vm.createContext(sandbox);

  for (const rel of extManifest.scripts) {
    if (rel === 'index.js') continue;
    const full = path.join(extDir, rel);
    vm.runInContext(fs.readFileSync(full, 'utf8'), vmCtx, { filename: full });
  }

  const reg = sandbox.LiveCanvasPetRegistry;
  assert.ok(reg, 'LiveCanvasPetRegistry must initialize');

  // 3. Verify exact 5 Art Classes × 22 Living Objects contract
  const expectedTaxonomy = [
    { id: 'sprite-hero', defaultVariant: 'gemini-neon', variants: ['gemini-neon', 'blackcat', 'gemini-classic', 'warrior'] },
    { id: 'arthropod', defaultVariant: 'prism', variants: ['prism', 'carbon', 'centipede', 'walknet', 'limbo'] },
    { id: 'glyph-blueprint', defaultVariant: 'whale', variants: ['whale', 'braille-cat', 'blueprint-line'] },
    { id: 'fantasy-actor', defaultVariant: 'odm', variants: ['odm', 'angel', 'cat', 'skeleton', 'gemini-star'] },
    { id: 'stylized-craft', defaultVariant: 'ink', variants: ['ink', 'pixel', 'poly3d', 'hologram', 'origami'] },
  ];
  const listed = reg.list();
  assert.equal(listed.length, 5, `Expected exactly 5 Art Classes, got ${listed.map((p) => p.id).join(', ')}`);
  let totalVariants = 0;
  for (let i = 0; i < expectedTaxonomy.length; i++) {
    const exp = expectedTaxonomy[i];
    const actual = listed[i];
    assert.equal(actual.id, exp.id);
    assert.equal(actual.defaultVariant, exp.defaultVariant);
    assert.deepEqual(Array.from(actual.variants, (v) => v.id), exp.variants);
    totalVariants += actual.variants.length;
  }
  assert.equal(totalVariants, 22, 'Total living objects across 5 Art Classes must equal 22');

  // 4. Verify ALL legacy alias mappings
  const aliasCases = [
    [['gemini-neon'], { id: 'sprite-hero', variant: 'gemini-neon' }],
    [['gemini-neon', 'blackcat'], { id: 'sprite-hero', variant: 'blackcat' }],
    [['gemini-blackcat'], { id: 'sprite-hero', variant: 'blackcat' }],
    [['gemini-classic'], { id: 'sprite-hero', variant: 'gemini-classic' }],
    [['warrior'], { id: 'sprite-hero', variant: 'warrior' }],
    [['ironclad-warrior'], { id: 'sprite-hero', variant: 'warrior' }],
    [['spider'], { id: 'arthropod', variant: 'prism' }],
    [['spider', 'carbon'], { id: 'arthropod', variant: 'carbon' }],
    [['spider', 'limbo'], { id: 'arthropod', variant: 'limbo' }],
    [['whale'], { id: 'glyph-blueprint', variant: 'whale' }],
    [['odm'], { id: 'fantasy-actor', variant: 'odm' }],
    [['angel'], { id: 'fantasy-actor', variant: 'angel' }],
    [['prism-spirit'], { id: 'fantasy-actor', variant: 'angel' }],
    [['cat'], { id: 'fantasy-actor', variant: 'cat' }],
    [['cyber-cat'], { id: 'fantasy-actor', variant: 'cat' }],
    [['skeleton'], { id: 'fantasy-actor', variant: 'skeleton' }],
    [['gemini'], { id: 'fantasy-actor', variant: 'gemini-star' }],
  ];
  for (const [args, expected] of aliasCases) {
    const got = reg.resolveAlias(...args);
    assert.deepEqual(got ? { id: got.id, variant: got.variant } : null, expected, `Alias failed for ${JSON.stringify(args)}`);
  }

  // 5. Step & render ALL 5 Classes × 22 Variants through full lifecycle (zero exceptions!)
  const fx = { reducedMotion: false, pushParticle() {}, emitBurst() {}, emitRing() {}, emitWave() {} };
  const vp = { width: 460, height: 620, rowHeight: 28 };
  for (const pet of listed) {
    for (const v of pet.variants) {
      const ctx2d = makeMockCtx();
      const st = pet.createState({ x: 320, y: 220 }, vp, v.id);
      assert.ok(st && st.pos, `Missing state/pos for ${pet.id}:${v.id}`);
      const target1 = { x: 180, y: 260, rowTop: 246, rowHeight: 28, rowY: 260, rowLeft: 60, rowRight: 380, text: 'const x = 1;' };
      const target2 = { x: 120, y: 460, rowTop: 446, rowHeight: 28, rowY: 460, rowLeft: 60, rowRight: 380, text: 'return x + 1;' };
      const a1 = pet.computeAnchor(target1, vp, st);
      assert.ok(Number.isFinite(a1.x) && Number.isFinite(a1.y), `Non-finite anchor for ${pet.id}:${v.id}`);

      pet.onEvent?.(st, 'seek', { mode: 'gen', target: target2, travelDist: 260 }, fx);
      pet.onEvent?.(st, 'insert', { target: target2 }, fx);
      pet.onEvent?.(st, 'char', { mode: 'gen', index: 0, ch: 'x', target: target2 }, fx);
      pet.onEvent?.(st, 'char', { mode: 'del', index: 2, ch: 'y', target: target2 }, fx);
      pet.onEvent?.(st, 'collapse', { target: target1 }, fx);
      pet.onEvent?.(st, 'lineComplete', { target: target2 }, fx);

      const phases = [
        { mode: 'seek', casting: false, activityPhase: 'thinking', isLight: false, reducedMotion: false },
        { mode: 'gen', casting: true, activityPhase: '', isLight: false, reducedMotion: false },
        { mode: 'del', casting: true, activityPhase: '', isLight: true, reducedMotion: false },
        { mode: 'done', casting: false, activityPhase: '', isLight: true, reducedMotion: true },
      ];
      let simT = 0;
      for (const ph of phases) {
        const a = pet.computeAnchor(target2, vp, st);
        for (let f = 0; f < 6; f++) {
          simT += 0.032;
          const env = { dt: 0.032, time: simT, variant: v.id, target: target2, anchor: a, viewport: vp, ...ph };
          pet.step(st, env, fx);
          pet.render(ctx2d, st, env, fx);
          assert.ok(Number.isFinite(st.pos.x) && Number.isFinite(st.pos.y), `NaN pos for ${pet.id}:${v.id}`);
        }
      }
      pet.onEvent?.(st, 'done', { target: target2 }, fx);
    }
  }
  assert.ok(drawCalls > 500, `Expected substantial Canvas2D draw activity, got ${drawCalls}`);

  // 6. Verify M10 Warrior L8 Orthogonal Stair invariant (dx * dy === 0 on every step!)
  const spriteHero = reg.get('sprite-hero');
  const wSt = spriteHero.createState({ x: 100, y: 120 }, vp, 'warrior');
  const goalAnchor = { x: 260, y: 280, lookX: 220, lookY: 280 };
  const goalTarget = { x: 220, y: 280, rowTop: 266, rowHeight: 28, rowY: 280, rowLeft: 60, rowRight: 360 };
  let sawVertical = false;
  let sawCorner = false;
  let sawHorizontal = false;
  for (let step = 0; step < 120; step++) {
    const prevX = wSt.pos.x;
    const prevY = wSt.pos.y;
    spriteHero.step(wSt, {
      dt: 0.02,
      time: step * 0.02,
      mode: 'seek',
      casting: false,
      activityPhase: '',
      variant: 'warrior',
      target: goalTarget,
      anchor: goalAnchor,
      viewport: vp,
      isLight: false,
      reducedMotion: false,
    }, fx);
    const dx = wSt.pos.x - prevX;
    const dy = wSt.pos.y - prevY;
    assert.equal(Math.abs(dx * dy) < 1e-6, true, `Warrior L8 diagonal violation: dx=${dx}, dy=${dy}`);
    if (wSt.sub.stairAxis === 'vertical') sawVertical = true;
    if (wSt.sub.stairAxis === 'corner_pause') sawCorner = true;
    if (wSt.sub.stairAxis === 'horizontal') sawHorizontal = true;
  }
  assert.ok(sawVertical && sawCorner && sawHorizontal, `Warrior L8 must execute vertical(${sawVertical}) -> corner_pause(${sawCorner}) -> horizontal(${sawHorizontal})`);
});

test('PYF-07 & PYF-13 & MM-01: ext_prefs numeric+ISO updatedAt & monotonic rev, app.js sendBeacon token, and specs/wire-contract.json', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'live-canvas-pyf-'));
  try {
    const store = createExtPrefsStore(tmpBase);
    const prefsPath = path.join(tmpBase, 'ext_prefs_demo-sync.json');

    // 1. ISO 8601 updatedAt on disk is cleanly parsed to integer ms
    const isoTs = '2026-12-03T05:30:00.000Z';
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({ id: 'demo-sync', rev: 5, updatedAt: isoTs, prefs: { mode: 'auto' } }),
      'utf8'
    );
    const readIso = store.read('demo-sync');
    assert.equal(readIso.rev, 5);
    assert.equal(readIso.updatedAt, Date.parse(isoTs));
    assert.equal(Number.isInteger(readIso.updatedAt), true);

    // 2. Write always emits integer Date.now() and increments rev monotonically (5 -> 6)
    const beforeWrite = Date.now();
    const w1 = store.write('demo-sync', { thoughtBubble: true });
    const afterWrite = Date.now();
    assert.equal(w1.rev, 6);
    assert.equal(Number.isInteger(w1.updatedAt), true);
    assert.ok(w1.updatedAt >= beforeWrite && w1.updatedAt <= afterWrite);

    // 3. Monotonic rev guard: even if a stale external writer regresses disk rev to 2, next write MUST advance past 6 (-> 7)
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({ id: 'demo-sync', rev: 2, updatedAt: 1700000000000, prefs: { mode: 'both' } }),
      'utf8'
    );
    const readNum = store.read('demo-sync', { bypassCache: true });
    assert.equal(readNum.updatedAt, 1700000000000);
    const w2 = store.write('demo-sync', { patrolEnabled: false });
    assert.equal(w2.rev, 7, 'rev must never regress on concurrent/stale read-modify-write');

    // 4. External writer advances rev to 12 -> write must bypass cache and advance to 13
    fs.writeFileSync(
      prefsPath,
      JSON.stringify({ id: 'demo-sync', rev: 12, updatedAt: 1700000001000, prefs: { mode: 'canvas' } }),
      'utf8'
    );
    const w3 = store.write('demo-sync', { scale: 1.2 });
    assert.equal(w3.rev, 13, 'write must observe external higher rev on disk');
    assert.equal(w3.prefs.mode, 'canvas');
    assert.equal(w3.prefs.scale, 1.2);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  // 5. PYF-13: sidecars/canvas/app.js sendBeacon MUST append ?token=<token> when present
  const appSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'app.js'), 'utf8');
  const beaconBlockMatch = appSrc.match(/if\s*\(useBeacon[\s\S]{0,600}navigator\.sendBeacon\([^)]+\)/);
  assert.ok(beaconBlockMatch, 'Expected sendBeacon block in sidecars/canvas/app.js');
  const beaconBlock = beaconBlockMatch[0];
  assert.match(beaconBlock, /URLSearchParams\(window\.location\.search\)\.get\(['"]token['"]\)/, 'sendBeacon must read token from window.location.search');
  assert.match(beaconBlock, /\/api\/presence\?token=/, 'sendBeacon must append ?token= to /api/presence');

  // 6. specs/wire-contract.json (UTF-8 no BOM) schema & 5x22 + 14 legacy aliases verification
  const wirePath = path.join(ROOT, 'specs', 'wire-contract.json');
  const wireBuf = fs.readFileSync(wirePath);
  assert.notDeepEqual([...wireBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'specs/wire-contract.json must be UTF-8 without BOM');
  const wire = JSON.parse(wireBuf.toString('utf8'));
  assert.equal(wire.plugin, 'live-canvas');
  assert.equal(wire.bridge.authHeader, 'X-LC-Token');
  assert.equal(wire.extPrefsSchema.updatedAt, 'integer_ms');
  assert.equal(wire.extPrefsSchema.rev, 'monotonic_int');
  assert.ok(wire.endpoints['/api/presence'] && wire.endpoints['/api/events'] && wire.endpoints['/api/ext-prefs']);
  assert.equal(wire.taxonomy.classes.length, 5);
  assert.equal(wire.taxonomy.classes.reduce((acc, c) => acc + c.objects.length, 0), 22);
  assert.equal(Object.keys(wire.taxonomy.legacyAliases).length, 14);
});

test('M-09 secret redaction, WR-03 zero-busy-wait Atomics.wait, and PYF-18 dead companion stub removal', () => {
  // 1. M-09: redactSecrets() must reliably scrub Google AIza keys, sk- keys, Bearer tokens, and X-LC-Token headers
  const fakeGoogleKey = 'AIza' + 'SyDummyKeyForRedactionTest0123456789';
  const fakeOpenAiKey = 'sk-' + 'projDummySecretKey0123456789abcdef';
  const fakeBearer = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dummySig12345';
  const fakeLcToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const rawLog = [
    `GOOGLE_API_KEY=${fakeGoogleKey}`,
    `OPENAI_KEY=${fakeOpenAiKey}`,
    `Authorization: Bearer ${fakeBearer}`,
    `X-LC-Token: ${fakeLcToken}`,
    `x-lc-token="${fakeLcToken}"`,
  ].join('\n');

  const scrubbed = redactSecrets(rawLog);
  assert.ok(!scrubbed.includes(fakeGoogleKey), 'AIza API key must be redacted');
  assert.ok(!scrubbed.includes(fakeOpenAiKey), 'sk- API key must be redacted');
  assert.ok(!scrubbed.includes(fakeBearer), 'Bearer token must be redacted');
  assert.ok(!scrubbed.includes(fakeLcToken), 'X-LC-Token header/value must be redacted');
  assert.ok(scrubbed.includes('[REDACTED_API_KEY]'));
  assert.ok(scrubbed.includes('[REDACTED_KEY]'));
  assert.ok(scrubbed.includes('Bearer [REDACTED]'));
  assert.ok(scrubbed.includes('X-LC-Token: [REDACTED]'));

  // 2. WR-03: hooks/capture.mjs must contain ZERO while(Date.now() busy-wait loops and use Atomics.wait
  const captureSrc = fs.readFileSync(path.join(ROOT, 'hooks', 'capture.mjs'), 'utf8');
  assert.equal(/while\s*\(\s*Date\.now\s*\(/.test(captureSrc), false, 'hooks/capture.mjs must have ZERO while (Date.now() busy-wait loops');
  assert.match(captureSrc, /Atomics\.wait\s*\(/, 'hooks/capture.mjs must use zero-CPU-spin Atomics.wait');

  // 3. PYF-18: dead launchInstalledCompanions stub removed from sidecars/canvas/main.mjs
  const sidecarSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'main.mjs'), 'utf8');
  assert.equal(sidecarSrc.includes('launchInstalledCompanions'), false, 'Dead launchInstalledCompanions() stub must be removed from sidecars/canvas/main.mjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'desktop-pet', 'DEPRECATED.md')), 'Legacy desktop-pet folder must be explicitly marked DEPRECATED.md');
});

test('V2-HYGIENE-01: sensitive path denylist blocks .env/keys/credentials/runtime.json/bridge.json/ext_prefs across Windows & POSIX paths', async () => {
  const mustBlock = [
    'C:\\work\\proj\\.env',
    'C:\\work\\proj\\.ENV.production',
    '/srv/app/.env.local',
    'D:\\certs\\server.KEY',
    '/etc/ssl/private/cert.pem',
    'C:\\keys\\signing.pfx',
    'C:\\keys\\store.P12',
    'C:\\home\\user\\.ssh\\id_rsa',
    '/home/user/.ssh/id_ed25519',
    'D:\\proj\\google-credentials.json',
    'D:\\proj\\CREDENTIALS\\config.json',
    'D:\\proj\\client_secret.json',
    'D:\\proj\\secrets\\db.yaml',
    'C:\\AppData\\antigravity-pet-director\\runtime.json',
    '/tmp/live-canvas/bridge.json',
    'C:\\data\\ext_prefs_custom.json',
  ];
  for (const p of mustBlock) {
    assert.equal(isSensitivePath(p), true, `isSensitivePath must block: ${p}`);
    assert.equal(shouldIgnorePath(p), true, `shouldIgnorePath must ignore: ${p}`);
  }
  assert.equal(shouldIgnorePath('D:\\proj\\src\\index.ts'), false, 'normal source file must not be ignored');

  // Subprocess hook behavior: reading/editing sensitive files must write ZERO cache files and ZERO scenes
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-hygiene-01-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const envFile = path.join(wsDir, '.env.production');
    const rtFile = path.join(wsDir, 'runtime.json');
    fs.writeFileSync(envFile, 'DATABASE_PASSWORD=super_secret_pw_999\n', 'utf8');
    fs.writeFileSync(rtFile, JSON.stringify({ pid: 123, port: 19540, token: 'a'.repeat(64) }), 'utf8');

    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: '11111111-1111-4111-8111-111111111111',
        cwd: wsDir,
        workspacePaths: [wsDir],
        stepIdx: 1,
        toolCall: { name: 'read_file', args: { Path: envFile } },
      },
      { PLUGIN_DATA: dataDir }
    );
    await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: '11111111-1111-4111-8111-111111111111',
        cwd: wsDir,
        workspacePaths: [wsDir],
        stepIdx: 2,
        toolCall: { name: 'edit_file', args: { Path: rtFile, Target: '19540', Replacement: '19541' } },
      },
      { PLUGIN_DATA: dataDir }
    );

    const cacheDir = path.join(dataDir, 'cache');
    const cacheEntries = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : [];
    assert.equal(cacheEntries.length, 0, 'sensitive files must never be cached');
    const scenesPath = path.join(dataDir, 'scenes.jsonl');
    assert.equal(fs.existsSync(scenesPath), false, 'sensitive files must never be appended to scenes.jsonl');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-HYGIENE-02: manifest-generated header redaction (X-DPET/X-DIR/X-SFX/X-LC/X-PD) + 64-hex redaction in cache/ and scenes.jsonl + scenes rotation', async () => {
  // 1. Verify manifest-generated token headers cover all ecosystem headers
  for (const hdr of ['X-LC-Token', 'X-DPET-Token', 'X-SFX-Token', 'X-DIR-Token', 'X-PD-Token']) {
    assert.ok(TOKEN_HEADER_NAMES.includes(hdr), `TOKEN_HEADER_NAMES must include ${hdr}`);
    const tok = '0123456789abcdef'.repeat(4);
    const out = redactSecrets(`${hdr}: ${tok}`);
    assert.equal(out, `${hdr}: [REDACTED]`, `must redact ${hdr}`);
  }
  const bareHex = 'abcdef0123456789'.repeat(4);
  assert.equal(redactSecrets(`session=${bareHex}`), 'session=[REDACTED_HEX_TOKEN]');
  const fakeRsaPem = ['-----BEGIN RSA ', 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA ', 'PRIVATE KEY-----'].join('');
  assert.equal(
    redactSecrets(fakeRsaPem),
    '[REDACTED_PRIVATE_KEY]'
  );

  // 2. End-to-end hook capture on normal source file containing secrets -> cache/ & scenes.jsonl must BOTH be redacted & scenes rotated
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-hygiene-02-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    const srcFile = path.join(wsDir, 'client.ts');
    const secretDpet = 'deadbeef'.repeat(8);
    const secretDir = 'cafebabe'.repeat(8);
    const fakeKey = 'sk-' + 'liveTestSecretValue9876543210';
    fs.writeFileSync(
      srcFile,
      [
        `const h1 = "X-DPET-Token: ${secretDpet}";`,
        `const h2 = "X-DIR-Token: ${secretDir}";`,
        `const k = "${fakeKey}";`,
        `const raw = "${'12345678'.repeat(8)}";`,
      ].join('\n'),
      'utf8'
    );

    const env = { PLUGIN_DATA: dataDir, LIVE_CANVAS_MAX_SCENES: '3', LIVE_CANVAS_COMPACT_BYTES: '1024' };
    for (let i = 1; i <= 5; i += 1) {
      await runCaptureHook(
        {
          hookEventName: 'PostToolUse',
          conversationId: '22222222-2222-4222-8222-222222222222',
          cwd: wsDir,
          workspacePaths: [wsDir],
          stepIdx: i,
          toolCall: { name: 'read_file', args: { Path: srcFile } },
        },
        env
      );
    }

    const cacheFiles = fs.readdirSync(path.join(dataDir, 'cache'));
    assert.equal(cacheFiles.length, 1);
    const cachedText = fs.readFileSync(path.join(dataDir, 'cache', cacheFiles[0]), 'utf8');
    assert.equal(cachedText.includes(secretDpet), false, 'cache must not contain raw X-DPET-Token');
    assert.equal(cachedText.includes(secretDir), false, 'cache must not contain raw X-DIR-Token');
    assert.equal(cachedText.includes(fakeKey), false, 'cache must not contain raw sk- key');
    assert.equal(cachedText.includes('12345678'.repeat(8)), false, 'cache must not contain raw 64-hex token');
    assert.ok(cachedText.includes('[REDACTED]'), 'cache must contain redacted markers');

    const scenesLines = fs.readFileSync(path.join(dataDir, 'scenes.jsonl'), 'utf8').trim().split('\n').filter(Boolean);
    assert.equal(scenesLines.length, 3, 'scenes.jsonl must rotate to LIVE_CANVAS_MAX_SCENES=3');
    const scenesRaw = scenesLines.join('\n');
    assert.equal(scenesRaw.includes(secretDpet), false, 'scenes.jsonl must not contain raw X-DPET-Token');
    assert.equal(scenesRaw.includes(secretDir), false, 'scenes.jsonl must not contain raw X-DIR-Token');
    assert.equal(scenesRaw.includes(fakeKey), false, 'scenes.jsonl must not contain raw sk- key');
    assert.equal(JSON.parse(scenesLines[scenesLines.length - 1]).seq, 5, 'rotation must keep newest scenes');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-HYGIENE-03: cache LRU cap (maxFiles + maxBytes + TTL) and cleanup-cache.mjs scrub legacy sensitive files', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-hygiene-03-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const cacheDir = path.join(dataDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    const nowMs = Date.now();
    const f1 = path.join(cacheDir, '1111111111111111111111111111111111111111.txt');
    const f2 = path.join(cacheDir, '2222222222222222222222222222222222222222.txt');
    const fOld = path.join(cacheDir, '3333333333333333333333333333333333333333.txt');
    fs.writeFileSync(f1, JSON.stringify({ pid: 99, port: 19540, token: 'f'.repeat(64) }), 'utf8');
    const fakePem = ['-----BEGIN ', 'PRIVATE KEY-----\nABC123\n-----END ', 'PRIVATE KEY-----\n'].join('');
    fs.writeFileSync(f2, fakePem, 'utf8');
    fs.writeFileSync(fOld, 'export const oldClean = 1;\n', 'utf8');
    const expiredDate = new Date(nowMs - 48 * 60 * 60 * 1000);
    fs.utimesSync(fOld, expiredDate, expiredDate);

    // 4 clean files with staggered mtimes (newest 2 should survive maxFiles=2)
    const cleanPaths = [];
    for (let i = 0; i < 4; i += 1) {
      const p = path.join(cacheDir, `clean_${i}.txt`);
      fs.writeFileSync(p, `export const idx = ${i};\n`, 'utf8');
      const t = new Date(nowMs - (4 - i) * 5000);
      fs.utimesSync(p, t, t);
      cleanPaths.push(p);
    }

    const report = cleanupLiveCanvasDataDir(dataDir, { maxFiles: 2, maxBytes: 4096, ttlMs: 3600_000, nowMs });
    assert.equal(report.cache.removedSensitive, 2, 'must remove both legacy sensitive sha1 cache files');
    assert.equal(report.cache.removedExpired, 1, 'must remove expired cache file');
    assert.equal(report.cache.removedLru, 2, 'must evict 2 oldest clean files via LRU');
    assert.equal(report.cache.remainingFiles, 2);
    assert.equal(fs.existsSync(f1), false);
    assert.equal(fs.existsSync(f2), false);
    assert.equal(fs.existsSync(fOld), false);
    assert.equal(fs.existsSync(cleanPaths[0]), false);
    assert.equal(fs.existsSync(cleanPaths[1]), false);
    assert.equal(fs.existsSync(cleanPaths[2]), true);
    assert.equal(fs.existsSync(cleanPaths[3]), true);

    // Also test maxBytes enforcement
    const big1 = path.join(cacheDir, 'big_older.txt');
    const big2 = path.join(cacheDir, 'big_newer.txt');
    fs.writeFileSync(big1, 'a'.repeat(700), 'utf8');
    fs.writeFileSync(big2, 'b'.repeat(700), 'utf8');
    const tOlder = new Date(nowMs - 1000);
    const tNewer = new Date(nowMs);
    fs.utimesSync(big1, tOlder, tOlder);
    fs.utimesSync(big2, tNewer, tNewer);
    const byteReport = pruneCacheDir(cacheDir, { maxFiles: 10, maxBytes: 1024, ttlMs: 3600_000, nowMs });
    assert.ok(byteReport.remainingBytes <= 1024, `remainingBytes ${byteReport.remainingBytes} must be <= 1024`);
    assert.equal(fs.existsSync(big2), true, 'newest fitting file must be kept');
    assert.equal(fs.existsSync(big1), false, 'older file pushing over maxBytes must be evicted');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-LOCK-01: withFileLock never performs unlocked writes when lock acquisition times out (A-05)', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-lock-01-'));
  try {
    const dataDir = path.join(tmpRoot, 'data');
    const wsDir = path.join(tmpRoot, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(wsDir, { recursive: true });

    // 1. Direct withFileLock check: held fresh lock dir -> fn MUST NOT be called
    const heldLock = path.join(dataDir, '.test.lock');
    fs.mkdirSync(heldLock);
    let ranUnlocked = false;
    const res = withFileLock(heldLock, () => {
      ranUnlocked = true;
      return 'bad';
    }, { maxRetries: 2, staleMs: 60_000 });
    assert.equal(res.acquired, false);
    assert.equal(ranUnlocked, false, 'withFileLock must NEVER execute callback without holding lock');

    // 2. Subprocess hook check: held .scenes.lock and .turn_state.lock -> zero unlocked writes
    const scenesLock = path.join(dataDir, '.scenes.lock');
    const turnLock = path.join(dataDir, '.turn_state.lock');
    fs.mkdirSync(scenesLock);
    fs.mkdirSync(turnLock);
    const srcFile = path.join(wsDir, 'app.ts');
    fs.writeFileSync(srcFile, 'export const v = 42;\n', 'utf8');

    const hookOut = await runCaptureHook(
      {
        hookEventName: 'PostToolUse',
        conversationId: '33333333-3333-4333-8333-333333333333',
        cwd: wsDir,
        workspacePaths: [wsDir],
        stepIdx: 1,
        toolCall: { name: 'read_file', args: { Path: srcFile } },
      },
      { PLUGIN_DATA: dataDir }
    );
    assert.equal(hookOut.stdout, '{}', 'hook must still return cleanly without breaking agent loop');
    assert.equal(fs.existsSync(path.join(dataDir, 'scenes.jsonl')), false, 'must NOT write scenes.jsonl when .scenes.lock is held');
    assert.equal(fs.existsSync(path.join(dataDir, 'turn_state.json')), false, 'must NOT write turn_state.json when .turn_state.lock is held');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-XSS-01: custom-bundles manifest HTML payloads are escaped in pet-stage-fx innerHTML and accent CSS is sanitized (C-04)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-xss-01-'));
  try {
    const bundleDir = path.join(tmpRoot, 'custom-bundles', 'xss-pet');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'atlas.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(
      path.join(bundleDir, 'manifest.json'),
      JSON.stringify({
        id: 'xss-pet',
        name: '<img src=x onerror=alert(1)>',
        shortName: '<svg onload=alert(2)>',
        description: '<script>evil()</script>',
        accent: 'red; background:url(javascript:alert(1))',
        atlas: 'atlas.png',
      }),
      'utf8'
    );

    const bundles = listCustomBundles(tmpRoot);
    assert.equal(bundles.length, 1);
    assert.equal(bundles[0].accent, '#60a5fa', 'malicious CSS accent must be rejected to safe hex default');

    // Execute real extensions/pet-stage-fx/index.js mount() in VM with malicious custom pet and inspect innerHTML
    const renderedHtmls = [];
    const makeEl = (tag) => {
      const children = [];
      let _innerHTML = '';
      const el = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        title: '',
        textContent: '',
        style: {
          props: {},
          setProperty(k, v) { this.props[k] = v; },
          removeProperty(k) { delete this.props[k]; },
        },
        classList: {
          add() {},
          remove() {},
          toggle() {},
          contains() { return false; },
        },
        get innerHTML() { return _innerHTML; },
        set innerHTML(val) {
          _innerHTML = String(val);
          if (_innerHTML) renderedHtmls.push(_innerHTML);
        },
        getContext() {
          return {
            setTransform() {}, clearRect() {}, save() {}, restore() {},
            beginPath() {}, arc() {}, fill() {}, stroke() {},
          };
        },
        appendChild(c) { children.push(c); return c; },
        addEventListener() {},
        removeEventListener() {},
        remove() {},
        querySelector() { return null; },
        closest() { return null; },
      };
      return el;
    };

    const maliciousPet = {
      id: 'xss-pet',
      name: bundles[0].name,
      shortName: bundles[0].shortName,
      tagline: bundles[0].description,
      icon: '<b>X</b>',
      accent: 'expression(alert(1))',
      accentLight: 'url(javascript:alert(1))',
      createState() { return { pos: { x: 100, y: 100 }, vel: { x: 0, y: 0 }, facing: 1 }; },
      computeAnchor() { return { x: 100, y: 100 }; },
      step() {},
      render() {},
    };

    const controlsRoot = makeEl('div');
    const overlayRoot = makeEl('div');
    let mountedExt = null;
    const sandbox = {
      console,
      Math,
      Date,
      Number,
      String,
      Array,
      Object,
      Map,
      Set,
      Promise,
      setTimeout: () => 0,
      clearTimeout() {},
      setInterval: () => 0,
      clearInterval() {},
      performance: { now: () => 0 },
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      document: {
        hidden: false,
        createElement: makeEl,
        addEventListener() {},
        removeEventListener() {},
      },
      window: {
        devicePixelRatio: 1,
        matchMedia: () => ({ matches: false }),
        localStorage: {
          getItem: (k) => (k === 'lc-pet-fx:selected' ? 'xss-pet' : (k === 'lc-pet-fx:taxonomy-v2' ? '1' : null)),
          setItem() {},
        },
        LiveCanvasHost: {
          registerExtension(ext) { mountedExt = ext; },
        },
        LiveCanvasPetRegistry: {
          list: () => [maliciousPet],
          categories: () => [{ id: 'custom', label: 'Custom', pets: [maliciousPet] }],
          has: (id) => id === 'xss-pet',
          get: (id) => (id === 'xss-pet' ? maliciousPet : null),
          getVariant: () => null,
          resolveAlias: () => null,
          onRegister: () => () => {},
        },
      },
    };
    sandbox.window.document = sandbox.document;
    sandbox.self = sandbox.window;
    sandbox.globalThis = sandbox.window;
    for (const coreFile of [
      'core/specs-bundle.js',
      'core/display-policy.js',
      'core/companion-fsm.js',
      'core/perch-solver.js',
      'core/kernel-probe.js',
      'core/asset-resolver.js',
    ]) {
      const src = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', coreFile), 'utf8');
      vm.runInNewContext(src, sandbox, { filename: `extensions/pet-stage-fx/${coreFile}` });
    }
    const indexSrc = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', 'index.js'), 'utf8');
    vm.runInNewContext(indexSrc, sandbox, { filename: 'extensions/pet-stage-fx/index.js' });
    assert.ok(mountedExt, 'pet-stage-fx must register extension');

    const cleanup = mountedExt.mount({
      getOverlayRoot: () => overlayRoot,
      getControlsRoot: () => controlsRoot,
      getViewport: () => ({ width: 420, height: 560, rowHeight: 32 }),
      getTheme: () => 'dark',
      on: () => () => {},
      off() {},
      registerSettingsSection() {},
      registerDisplayChoice: () => ({ get: () => 'canvas', set() {}, unregister() {} }),
      registerDisplayToggle: () => ({ get: () => true, set() {}, unregister() {} }),
      getExtPrefs: async () => null,
      setExtPrefs: async () => null,
      listCustomBundles: async () => [],
      notifyPopoverOpen() {},
      getStore() {},
      setStore() {},
      getAssetUrl: () => '',
      getCustomBundleAssetUrl: () => '',
    });
    if (typeof cleanup === 'function') cleanup();

    const joined = renderedHtmls.join('\n');
    assert.ok(joined.includes('&lt;img src=x onerror=alert(1)&gt;'), 'pet.name must be HTML-escaped in innerHTML');
    assert.ok(joined.includes('&lt;svg onload=alert(2)&gt;'), 'shortName must be HTML-escaped in innerHTML');
    assert.ok(joined.includes('&lt;script&gt;evil()&lt;/script&gt;'), 'tagline must be HTML-escaped in innerHTML');
    assert.equal(/<img\b|<svg\b|<script\b/i.test(joined), false, 'raw HTML/script tags must NEVER appear in innerHTML');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-BUILDID-01: readBuildInfo & sidecar /status and /health expose buildId and startedAt (#19 C2)', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-buildid-01-'));
  try {
    // 1. Missing build-info.json -> buildId === "dev"
    const devInfo = readBuildInfo(tmpRoot);
    assert.equal(devInfo.buildId, 'dev');
    assert.equal(devInfo.plugin, 'live-canvas');

    // 2. Present build-info.json -> exact buildId & builtAt
    fs.writeFileSync(
      path.join(tmpRoot, 'build-info.json'),
      JSON.stringify({ plugin: 'live-canvas', version: '1.1.0', buildId: 'sha256-testbuildid001', builtAt: '2026-12-03T09:00:00Z' }),
      'utf8'
    );
    const liveInfo = readBuildInfo(tmpRoot);
    assert.equal(liveInfo.buildId, 'sha256-testbuildid001');
    assert.equal(liveInfo.builtAt, '2026-12-03T09:00:00Z');

    // 3. Loopback bridge /status and /health serve buildId & startedAt
    const startedAt = Date.now();
    const bridge = startLoopbackBridge({
      dataDir: tmpRoot,
      dispatch: ({ method, pathname }) => {
        if ((pathname === '/status' || pathname === '/health') && method === 'GET') {
          return {
            status: 200,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(buildStatusPayload({ buildInfo: liveInfo, startedAt })),
          };
        }
        return null;
      },
    });
    try {
      const info = await bridge.ready;
      for (const ep of ['/status', '/health']) {
        const res = await fetch(`${info.url}${ep}`, { headers: { 'X-LC-Token': info.token } });
        assert.equal(res.status, 200, `${ep} must return 200`);
        const body = await res.json();
        assert.equal(body.ok, true);
        assert.equal(body.plugin, 'live-canvas');
        assert.equal(body.buildId, 'sha256-testbuildid001');
        assert.equal(body.startedAt, startedAt);
      }
    } finally {
      await bridge.close();
    }

    // 4. Verify sidecars/canvas/main.mjs wires /status, /health, readBuildInfo, and startup pruneCacheDir
    const sidecarSrc = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'main.mjs'), 'utf8');
    assert.match(sidecarSrc, /readBuildInfo\s*\(/, 'sidecars/canvas/main.mjs must read build-info.json via readBuildInfo()');
    assert.match(sidecarSrc, /app\.api\(\s*['"]\/status['"]/, 'sidecar must register GET /status');
    assert.match(sidecarSrc, /app\.api\(\s*['"]\/health['"]/, 'sidecar must register GET /health');
    assert.match(sidecarSrc, /pruneCacheDir\s*\(/, 'sidecar must run startup cache cleanup');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// Helper for writing synthetic transcript.jsonl steps in isolated brain directories
function writeSyntheticTranscript(brainDir, convId, lines, mtimeMs = Date.now()) {
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const fp = path.join(logsDir, 'transcript.jsonl');
  const content = lines.map((obj) => JSON.stringify(obj)).join('\n') + '\n';
  fs.writeFileSync(fp, content, 'utf8');
  const d = new Date(mtimeMs);
  fs.utimesSync(fp, d, d);
  return fp;
}

test('V2-RELAY-01: main stopped or parked on swarm_wait relays active swarm worker (@rust), skips monitor/narrator/killed, filters noise', () => {
  clearTranscriptStreamCache();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-01-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const rustId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const monId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const deadId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const now = Date.now();

    const swarmDir = path.join(brainDir, rootId, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(
      path.join(swarmDir, 'members.json'),
      JSON.stringify({
        title: 'Test Swarm',
        members: {
          coordinator: { conversation_id: rootId, role: 'coordinator', wake_mode: 'mentions', killed: false },
          rust: { conversation_id: rustId, role: 'worker', wake_mode: 'working', killed: false },
          monitor: { conversation_id: monId, role: 'worker', wake_mode: 'working', killed: false },
          killedguy: { conversation_id: deadId, role: 'worker', wake_mode: 'working', killed: true },
        },
      }),
      'utf8'
    );

    // Main transcript parked on swarm_wait
    writeSyntheticTranscript(
      brainDir,
      rootId,
      [
        { step_index: 1, type: 'USER_INPUT', created_at: now - 5000, content: 'audit plugins' },
        { step_index: 2, type: 'PLANNER_RESPONSE', created_at: now - 1000, tool_calls: [{ name: 'swarm_wait', args: { since: 10 } }] },
      ],
      now - 1000
    );

    // @rust transcript: noise read_board + real edit_file config.rs
    writeSyntheticTranscript(
      brainDir,
      rustId,
      [
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 2000, tool_calls: [{ name: 'read_board', args: { since: 1 } }] },
        { step_index: 2, type: 'TOOL_RESULT', created_at: now - 1900, status: 'SUCCESS', content: '{"messages":[]}' },
        {
          step_index: 3,
          type: 'PLANNER_RESPONSE',
          created_at: now - 800,
          thinking: 'Fixing DPI coordinate scaling in config.rs',
          tool_calls: [{ name: 'edit_file', args: { Path: 'src/config.rs', Target: 'old_dpi()', Replacement: 'per_monitor_v2()' } }],
        },
        { step_index: 4, type: 'TOOL_RESULT', created_at: now - 700, status: 'SUCCESS', content: 'Made 1 replacement' },
      ],
      now - 500
    );
    writeSyntheticTranscript(brainDir, monId, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 100, tool_calls: [{ name: 'read_board', args: {} }] }], now - 100);
    writeSyntheticTranscript(brainDir, deadId, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 100, tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo hi' } }] }], now - 100);

    const discovered = discoverSubagents(rootId, { brainDir, now });
    assert.deepEqual(discovered.map((c) => c.label), ['@rust'], 'must skip coordinator, monitor, and killed members');

    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs: createExtPrefsStore(dataDir) });
    const mainTx = readTranscriptStream(rootId, { brainDir, noiseTools: ctrl.getConfig().noiseTools });

    // Case A: main parked on swarm_wait
    const rWait = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: true, agentStatus: 'running', activity: { tool: 'swarm_wait', timestamp: now - 1000 } },
      mainTxStream: mainTx,
      now,
    });
    assert.equal(rWait.active, true, 'must relay when main is parked on swarm_wait');
    assert.equal(rWait.target.label, '@rust');
    assert.equal(rWait.target.kind, 'swarm');
    assert.ok(rWait.scenes.length >= 1, 'must pull @rust substantive scenes');
    assert.equal(rWait.scenes.some((s) => s.tool === 'read_board'), false, 'must filter read_board noise');
    assert.equal(rWait.scenes[0].agentSource, 'subagent');
    assert.equal(rWait.scenes[0].subagentName, '@rust');
    assert.equal(rWait.scenes[0].subagentId, rustId);
    assert.equal(rWait.scenes[0].rootConversationId, rootId);

    // Case B: main stopped
    const rStopped = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: mainTx,
      now: now + 200,
    });
    assert.equal(rStopped.active, true, 'must relay when main is stopped');
    assert.equal(rStopped.target.label, '@rust');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-RELAY-02: main agent immediately reclaims focus when real tool call resumes', () => {
  clearTranscriptStreamCache();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-02-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const rustId = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const t0 = Date.now();

    const swarmDir = path.join(brainDir, rootId, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(
      path.join(swarmDir, 'members.json'),
      JSON.stringify({ members: { rust: { conversation_id: rustId, role: 'worker', wake_mode: 'working', killed: false } } }),
      'utf8'
    );
    writeSyntheticTranscript(
      brainDir,
      rustId,
      [
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: t0 - 500, tool_calls: [{ name: 'run_command', args: { CommandLine: 'cargo test', toolSummary: 'Cargo tests' } }] },
        { step_index: 2, type: 'TOOL_RESULT', created_at: t0 - 400, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\n13 passed' },
      ],
      t0 - 300
    );

    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs: createExtPrefsStore(dataDir) });
    const r1 = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: { scenes: [], latestToolName: '', latestSubstantiveAt: 0 },
      now: t0,
    });
    assert.equal(r1.active, true);
    assert.equal(r1.target.label, '@rust');

    // Main resumes real edit_file -> immediately reclaims focus!
    const r2 = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: true, agentStatus: 'running', activity: { tool: 'edit_file', label: '编辑 · main.mjs', timestamp: t0 + 200 } },
      mainTxStream: { scenes: [], latestToolName: 'edit_file', latestSubstantiveAt: t0 + 200 },
      now: t0 + 300,
    });
    assert.equal(r2.active, false, 'main must immediately reclaim focus on real tool activity');
    assert.equal(r2.target, null);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-RELAY-03: dual concurrent workers sticky focus and strictly monotonic txSeq across Main <-> @rust <-> @verifier-a <-> Main', () => {
  clearTranscriptStreamCache();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-03-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = '33333333-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const rustId = '44444444-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const verId = '55555555-cccc-4ccc-8ccc-cccccccccccc';
    const t0 = Date.now();

    const swarmDir = path.join(brainDir, rootId, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    const membersPath = path.join(swarmDir, 'members.json');
    fs.writeFileSync(
      membersPath,
      JSON.stringify({
        members: {
          rust: { conversation_id: rustId, role: 'worker', wake_mode: 'working', killed: false },
          'verifier-a': { conversation_id: verId, role: 'worker', wake_mode: 'working', killed: false },
        },
      }),
      'utf8'
    );

    // Main has high step index (120), @rust has step 10, @verifier-a has step 3
    writeSyntheticTranscript(
      brainDir,
      rootId,
      [
        { step_index: 120, type: 'PLANNER_RESPONSE', created_at: t0 - 10000, tool_calls: [{ name: 'run_command', args: { CommandLine: 'git status' } }] },
        { step_index: 121, type: 'TOOL_RESULT', created_at: t0 - 9900, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nclean' },
      ],
      t0 - 9900
    );
    writeSyntheticTranscript(
      brainDir,
      rustId,
      [
        { step_index: 10, type: 'PLANNER_RESPONSE', created_at: t0 - 1000, tool_calls: [{ name: 'run_command', args: { CommandLine: 'cargo check' } }] },
        { step_index: 11, type: 'TOOL_RESULT', created_at: t0 - 900, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nok' },
      ],
      t0 - 500
    );
    writeSyntheticTranscript(
      brainDir,
      verId,
      [
        { step_index: 3, type: 'PLANNER_RESPONSE', created_at: t0 - 1500, tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test' } }] },
        { step_index: 4, type: 'TOOL_RESULT', created_at: t0 - 1400, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\npass' },
      ],
      t0 - 1200
    );

    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs: createExtPrefsStore(dataDir) });
    const mainTx1 = readTranscriptStream(rootId, { brainDir });
    const projMain1 = ctrl.projectScenes(rootId, rootId, mainTx1.scenes, null);
    let cursorTx = Math.max(...projMain1.map((s) => s.txSeq));
    assert.equal(cursorTx, 1);

    // 1. Focus @rust (fresher at t0)
    const rRust = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: mainTx1,
      now: t0,
    });
    assert.equal(rRust.target.label, '@rust');
    const newRustScenes = rRust.scenes.filter((s) => s.txSeq > cursorTx);
    assert.equal(newRustScenes.length, 1, 'switching from Main step 120 -> @rust step 10 must NOT drop scenes');
    cursorTx = Math.max(cursorTx, ...newRustScenes.map((s) => s.txSeq));
    assert.equal(cursorTx, 2);

    // 2. @verifier-a updates 1s later (within 5000ms stickyFocusMs): @rust stays focused!
    const verFp = path.join(brainDir, verId, '.system_generated', 'logs', 'transcript.jsonl');
    const d1 = new Date(t0 + 1000);
    fs.utimesSync(verFp, d1, d1);
    const rSticky = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: mainTx1,
      now: t0 + 1200,
    });
    assert.equal(rSticky.target.label, '@rust', 'stickyFocusMs must hold @rust for >= 5000ms without thrashing');

    // 3. After stickyFocusMs (5000ms) elapses (or @rust parks in mentions), focus switches cleanly to @verifier-a with higher monotonic txSeq!
    const rVer = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: mainTx1,
      now: t0 + 5500,
    });
    assert.equal(rVer.target.label, '@verifier-a', 'must switch to fresher @verifier-a once stickyFocusMs expires');
    const newVerScenes = rVer.scenes.filter((s) => s.txSeq > cursorTx);
    assert.equal(newVerScenes.length, 1, 'switching @rust step 10 -> @verifier-a step 3 must NOT drop scenes');
    cursorTx = Math.max(cursorTx, ...newVerScenes.map((s) => s.txSeq));
    assert.equal(cursorTx, 3);

    // 4. Main adds step 125 -> new Main scene gets txSeq=4 > cursorTx (zero lost frames returning to Main)
    writeSyntheticTranscript(
      brainDir,
      rootId,
      [
        { step_index: 120, type: 'PLANNER_RESPONSE', created_at: t0 - 10000, tool_calls: [{ name: 'run_command', args: { CommandLine: 'git status' } }] },
        { step_index: 121, type: 'TOOL_RESULT', created_at: t0 - 9900, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nclean' },
        { step_index: 125, type: 'PLANNER_RESPONSE', created_at: t0 + 6000, tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo done' } }] },
        { step_index: 126, type: 'TOOL_RESULT', created_at: t0 + 6100, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\ndone' },
      ],
      t0 + 6100
    );
    const mainTx2 = readTranscriptStream(rootId, { brainDir });
    const projMain2 = ctrl.projectScenes(rootId, rootId, mainTx2.scenes, null);
    const newMainScenes = projMain2.filter((s) => s.txSeq > cursorTx);
    assert.equal(newMainScenes.length, 1, 'returning to Main must emit new scene with txSeq > cursorTx');
    assert.equal(newMainScenes[0].txSeq, 4);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-RELAY-04: plain invoke_subagent (no swarm/members.json, only subagents/*.json) is discovered and relayed', () => {
  clearTranscriptStreamCache();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-04-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = '66666666-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const subId = '77777777-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const now = Date.now();

    const subDir = path.join(brainDir, rootId, '.system_generated', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      path.join(subDir, `${subId}.json`),
      JSON.stringify({
        conversationId: subId,
        subagentDescriptor: { typeName: 'researcher', role: 'Code Auditor' },
        state: 'SUBAGENT_STATE_ALIVE',
      }),
      'utf8'
    );
    writeSyntheticTranscript(
      brainDir,
      subId,
      [
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 400, tool_calls: [{ name: 'grep_search', args: { Query: 'validateConfig' } }] },
        { step_index: 2, type: 'TOOL_RESULT', created_at: now - 300, status: 'SUCCESS', content: 'spec-loader.mjs:256' },
      ],
      now - 200
    );

    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs: createExtPrefsStore(dataDir) });
    const res = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: { scenes: [], latestToolName: '', latestSubstantiveAt: 0 },
      now,
    });
    assert.equal(res.active, true);
    assert.equal(res.target.kind, 'subagent');
    assert.equal(res.target.label, 'Code Auditor');
    assert.equal(res.scenes.length, 1);
    assert.equal(res.scenes[0].subagentName, 'Code Auditor');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-RELAY-05: privacy redline blocks subagent .env/runtime.json reads, redacts X-DPET/X-DIR tokens, and writes ZERO cache files', () => {
  clearTranscriptStreamCache();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-05-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = '88888888-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const subId = '99999999-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const now = Date.now();
    const secretDpet = 'aabbccdd'.repeat(8);
    const secretDir = '11223344'.repeat(8);

    const swarmDir = path.join(brainDir, rootId, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(
      path.join(swarmDir, 'members.json'),
      JSON.stringify({ members: { rust: { conversation_id: subId, role: 'worker', wake_mode: 'working', killed: false } } }),
      'utf8'
    );
    writeSyntheticTranscript(
      brainDir,
      subId,
      [
        { step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 1000, tool_calls: [{ name: 'read_file', args: { Path: 'C:\\work\\.env.production' } }] },
        { step_index: 2, type: 'TOOL_RESULT', created_at: now - 950, status: 'SUCCESS', content: 'DB_PASSWORD=top_secret_plain_value' },
        { step_index: 3, type: 'PLANNER_RESPONSE', created_at: now - 900, tool_calls: [{ name: 'read_file', args: { Path: 'C:\\AppData\\runtime.json' } }] },
        { step_index: 4, type: 'TOOL_RESULT', created_at: now - 850, status: 'SUCCESS', content: `{"token":"${secretDpet}"}` },
        {
          step_index: 5,
          type: 'PLANNER_RESPONSE',
          created_at: now - 500,
          tool_calls: [{ name: 'run_command', args: { CommandLine: `curl -H "X-DPET-Token: ${secretDpet}" http://127.0.0.1:19530/status` } }],
        },
        {
          step_index: 6,
          type: 'TOOL_RESULT',
          created_at: now - 400,
          status: 'SUCCESS',
          content: `Command exited with code 0.\nCommand output:\nX-DIR-Token: ${secretDir}\nok`,
        },
      ],
      now - 300
    );

    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs: createExtPrefsStore(dataDir) });
    const res = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: { scenes: [], latestToolName: '', latestSubstantiveAt: 0 },
      now,
    });
    assert.equal(res.active, true);
    const serialized = JSON.stringify(res);
    assert.equal(serialized.includes('top_secret_plain_value'), false, '.env content must NEVER appear in relayed output');
    assert.equal(serialized.includes('.env.production'), false, '.env path must be blocked');
    assert.equal(serialized.includes('runtime.json'), false, 'runtime.json must be blocked');
    assert.equal(serialized.includes(secretDpet), false, 'X-DPET-Token must be redacted');
    assert.equal(serialized.includes(secretDir), false, 'X-DIR-Token must be redacted');
    assert.ok(serialized.includes('[REDACTED]'), 'redaction marker must be present');
    assert.equal(fs.existsSync(path.join(dataDir, 'cache')), false, 'subagent relay must NEVER write to cache/');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('V2-RELAY-06: data-driven specs/subagent-relay.json + runtime overrides (mode/grace/sticky/ignoreRoles/noiseTools) + authenticated /api/relay-config', async () => {
  clearTranscriptStreamCache();
  // 1. Spec SSOT validation (UTF-8 without BOM)
  const specPath = path.join(ROOT, 'specs', 'subagent-relay.json');
  const specBuf = fs.readFileSync(specPath);
  assert.notDeepEqual([...specBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'specs/subagent-relay.json must be UTF-8 without BOM');
  const spec = loadRelaySpec(specPath);
  assert.deepEqual(spec.modes, ['auto_when_idle', 'always_follow_active', 'pinned', 'off']);
  assert.equal(spec.defaults.mode, 'auto_when_idle');
  assert.equal(spec.defaults.mainIdleGraceMs, 3500);
  assert.equal(spec.defaults.stickyFocusMs, 5000);

  // Bounds clamping check
  const clamped = validateRelayConfig({ mainIdleGraceMs: 10, stickyFocusMs: 999999, mode: 'bogus' }, spec);
  assert.equal(clamped.mode, 'auto_when_idle');
  assert.equal(clamped.mainIdleGraceMs, spec.bounds.mainIdleGraceMs.min);
  assert.equal(clamped.stickyFocusMs, spec.bounds.stickyFocusMs.max);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-relay-06-'));
  try {
    const brainDir = path.join(tmpRoot, 'brain');
    const dataDir = path.join(tmpRoot, 'data');
    const rootId = 'aaaaaaaa-1111-4111-8111-111111111111';
    const rustId = 'bbbbbbbb-2222-4222-8222-222222222222';
    const monId = 'cccccccc-3333-4333-8333-333333333333';
    const verId = 'dddddddd-4444-4444-8444-444444444444';
    const now = Date.now();

    const swarmDir = path.join(brainDir, rootId, '.system_generated', 'swarm');
    fs.mkdirSync(swarmDir, { recursive: true });
    fs.writeFileSync(
      path.join(swarmDir, 'members.json'),
      JSON.stringify({
        members: {
          rust: { conversation_id: rustId, role: 'worker', wake_mode: 'working', killed: false },
          monitor: { conversation_id: monId, role: 'worker', wake_mode: 'working', killed: false },
          'verifier-a': { conversation_id: verId, role: 'worker', wake_mode: 'working', killed: false },
        },
      }),
      'utf8'
    );
    writeSyntheticTranscript(brainDir, rustId, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 500, tool_calls: [{ name: 'run_command', args: { CommandLine: 'cargo build' } }] }, { step_index: 2, type: 'TOOL_RESULT', created_at: now - 400, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nfinished' }], now - 400);
    writeSyntheticTranscript(brainDir, monId, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 200, tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo watch' } }] }, { step_index: 2, type: 'TOOL_RESULT', created_at: now - 150, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nwatch' }], now - 150);
    writeSyntheticTranscript(brainDir, verId, [{ step_index: 1, type: 'PLANNER_RESPONSE', created_at: now - 100, tool_calls: [{ name: 'run_command', args: { CommandLine: 'node --test' } }] }, { step_index: 2, type: 'TOOL_RESULT', created_at: now - 80, status: 'SUCCESS', content: 'Command exited with code 0.\nCommand output:\nok' }], now - 80);

    const extPrefs = createExtPrefsStore(dataDir);
    const ctrl = createSubagentRelayController({ brainDir, dataDir, extPrefs });

    // a) mode: "off" completely disables relay
    ctrl.setConfig({ mode: 'off' });
    const rOff = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: { scenes: [], latestToolName: '', latestSubstantiveAt: 0 },
      now,
    });
    assert.equal(rOff.active, false);
    assert.equal(rOff.mode, 'off');

    // b) mainIdleGraceMs override: main activity 2000ms ago stays on main when grace=5000, relays when grace=1000
    ctrl.setConfig({ mode: 'auto_when_idle', mainIdleGraceMs: 5000 });
    const mainActive2sAgo = { agentActive: true, agentStatus: 'running', activity: { tool: 'edit_file', timestamp: now - 2000 } };
    const mainStream2sAgo = { scenes: [], latestToolName: 'edit_file', latestSubstantiveAt: now - 2000 };
    assert.equal(ctrl.evaluate({ rootConvId: rootId, mainLifecycle: mainActive2sAgo, mainTxStream: mainStream2sAgo, now }).active, false);
    ctrl.setConfig({ mainIdleGraceMs: 1000 });
    assert.equal(ctrl.evaluate({ rootConvId: rootId, mainLifecycle: mainActive2sAgo, mainTxStream: mainStream2sAgo, now }).active, true);

    // c) mode: "always_follow_active" follows fresher subagent even when main is within grace
    ctrl.setConfig({ mode: 'always_follow_active', mainIdleGraceMs: 10000 });
    const rFollow = ctrl.evaluate({ rootConvId: rootId, mainLifecycle: mainActive2sAgo, mainTxStream: mainStream2sAgo, now });
    assert.equal(rFollow.active, true, 'always_follow_active must follow fresher subagent');

    // d) mode: "pinned" locks to specific convId even while main is actively editing
    ctrl.setConfig({ mode: 'pinned', pinnedConvId: rustId });
    const rPinned = ctrl.evaluate({ rootConvId: rootId, mainLifecycle: mainActive2sAgo, mainTxStream: mainStream2sAgo, now });
    assert.equal(rPinned.active, true);
    assert.equal(rPinned.target.convId, rustId);

    // e) stickyFocusMs: 0 allows immediate switch to fresher worker without waiting 5s
    ctrl.setConfig({ mode: 'auto_when_idle', stickyFocusMs: 0, pinnedConvId: '' });
    const rNoSticky = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: false, agentStatus: 'stopped', activity: null },
      mainTxStream: { scenes: [], latestToolName: '', latestSubstantiveAt: 0 },
      now: now + 100,
    });
    assert.equal(rNoSticky.target.label, '@verifier-a', 'stickyFocusMs=0 must switch immediately to freshest worker');

    // f) ignoreRoles override: removing "monitor" exposes @monitor; adding "verifier-a" hides @verifier-a
    const customDisc = discoverSubagents(rootId, { brainDir, config: { ignoreRoles: ['verifier-a'] }, now });
    assert.equal(customDisc.some((c) => c.label === '@monitor'), true, 'removing monitor from ignoreRoles must expose @monitor');
    assert.equal(customDisc.some((c) => c.label === '@verifier-a'), false, 'adding verifier-a to ignoreRoles must exclude @verifier-a');

    // g) noiseTools override: treating custom_poll as noise triggers idle relay
    ctrl.setConfig({ mode: 'auto_when_idle', mainIdleGraceMs: 10000, noiseTools: ['custom_poll'] });
    const rCustomNoise = ctrl.evaluate({
      rootConvId: rootId,
      mainLifecycle: { agentActive: true, agentStatus: 'running', activity: { tool: 'custom_poll', timestamp: now - 100 } },
      mainTxStream: { scenes: [], latestToolName: 'custom_poll', latestSubstantiveAt: 0 },
      now,
    });
    assert.equal(rCustomNoise.active, true, 'custom noiseTools entry must trigger idle relay');

    // h) Authenticated /api/relay-config over loopback bridge (X-LC-Token required)
    const bridge = startLoopbackBridge({
      dataDir,
      dispatch: ({ method, pathname, body }) => {
        if (pathname === '/api/relay-config') {
          if (method === 'POST') {
            return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, config: ctrl.setConfig(body || {}) }) };
          }
          return { status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, config: ctrl.getConfig(), uiOptions: ctrl.spec.uiOptions }) };
        }
        return null;
      },
    });
    try {
      const info = await bridge.ready;
      const unauth = await fetch(`${info.url}/api/relay-config`);
      assert.equal(unauth.status, 401, '/api/relay-config must require X-LC-Token');
      const postRes = await fetch(`${info.url}/api/relay-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-LC-Token': info.token },
        body: JSON.stringify({ mode: 'auto_when_idle', mainIdleGraceMs: 4200, showSourceBadge: false }),
      });
      assert.equal(postRes.status, 200);
      const saved = await postRes.json();
      assert.equal(saved.config.mainIdleGraceMs, 4200);
      assert.equal(saved.config.showSourceBadge, false);
      const persisted = extPrefs.read(spec.prefsNamespace, { bypassCache: true });
      assert.equal(persisted.prefs.mainIdleGraceMs, 4200, 'relay config must persist atomically in extPrefs');
    } finally {
      await bridge.close();
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

// Helper to load sidecars/canvas/flow-controller.js cleanly into an isolated VM sandbox
function loadFlowControllerModule() {
  const src = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'flow-controller.js'), 'utf8');
  const ctx = {
    window: {},
    globalThis: {},
    setTimeout,
    clearTimeout,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(src, ctx, { filename: 'flow-controller.js' });
  return ctx.LiveCanvasFlow;
}

// Helper to load pet-stage-fx specs + display-policy into an isolated VM sandbox
function loadPetDisplayPolicyModule() {
  const ctx = {
    window: {},
    globalThis: {},
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  for (const rel of ['core/specs-bundle.js', 'core/display-policy.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', rel), 'utf8');
    vm.runInNewContext(src, ctx, { filename: rel });
  }
  return { specs: ctx.LiveCanvasPetSpecs, policy: ctx.LiveCanvasPetPolicy };
}

test('V2-P5-LAYOUT-01: 3-band zero-occlusion layout (WCAG 2.4.11), compact Worker pill bar, and data-driven petDockMode default bottom_dock', () => {
  const html = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'sidecars', 'canvas', 'styles.css'), 'utf8');
  const flow = loadFlowControllerModule();
  const { specs, policy } = loadPetDisplayPolicyModule();

  // 1) Three-band vertical structure: non-floating topbar -> flex viewport -> collapsible bottom dock bar
  assert.ok(html.includes('data-layout="three-band-zero-occlusion"'));
  assert.ok(html.includes('<header class="canvas-topbar"'));
  assert.ok(html.includes('id="workerPillBar"'));
  assert.ok(html.includes('<main id="apertureViewport"'));
  assert.ok(html.includes('<footer id="canvasBottomBar"'));
  assert.ok(html.includes('id="extDockRoot"'));
  assert.ok(html.includes('id="returnLiveBtn"'));
  assert.ok(html.includes('id="dockCollapseBtn"'));
  assert.equal(html.includes('class="floating-controls"'), false, 'floating overlay cluster over code L13 must be removed');

  // 2) CSS enforces zero occlusion, 14px right-edge code fade, soft-wrap for prose/docs, and prefers-reduced-motion
  assert.ok(css.includes('.canvas-topbar'));
  assert.ok(css.includes('.canvas-bottom-bar'));
  assert.ok(css.includes('calc(100% - 14px)'), 'code lines must expose 14px soft right-edge horizontal fade');
  assert.ok(css.includes('.slot-row.is-soft-wrap'));
  assert.ok(css.includes('prefers-reduced-motion: reduce'));

  // 3) Worker pill bar: 0 candidates -> empty (0px overhead); active candidates -> [主 ●] [@rust +3] [@verifier ✓] with stable colors
  assert.equal(flow.buildWorkerPills({ relay: { candidates: [] } }).length, 0);
  const pillsA = flow.buildWorkerPills({
    relay: {
      active: true,
      target: { convId: 'sub-rust', label: '@rust' },
      candidates: [
        { convId: 'sub-rust', label: '@rust', active: true, sceneCount: 3 },
        { convId: 'sub-ver', label: '@verifier', active: false },
      ],
    },
    relayConfig: { mode: 'auto_when_idle', pinnedConvId: '' },
    agentActive: true,
    scrollPaused: false,
  });
  assert.equal(pillsA.length, 3);
  assert.equal(pillsA[0].label, '主');
  assert.equal(pillsA[1].label, '@rust');
  assert.equal(pillsA[1].focused, true);
  assert.equal(pillsA[1].statusGlyph, '+3');
  assert.equal(pillsA[2].label, '@verifier');
  assert.equal(pillsA[2].statusGlyph, '✓');
  assert.equal(flow.stableWorkerColor('@rust'), flow.stableWorkerColor('@rust'), 'worker pill color must be deterministic');

  // 4) Data-driven petDockMode defaults to bottom_dock and gates side_margin to wide panes >= 520px
  assert.equal(specs.displayPolicy.petDockPolicy.defaultMode, 'bottom_dock');
  assert.equal(specs.displayPolicy.petDockPolicy.sideMarginMinWidthPx, 520);
  assert.equal(policy.normalizePrefs({}).petDockMode, 'bottom_dock');
  assert.equal(policy.resolveEffectivePetDockMode({ petDockMode: 'bottom_dock' }, 700), 'bottom_dock');
  assert.equal(policy.resolveEffectivePetDockMode({ petDockMode: 'side_margin' }, 380), 'bottom_dock', 'narrow <520px sidebar must stay in bottom_dock');
  assert.equal(policy.resolveEffectivePetDockMode({ petDockMode: 'side_margin' }, 560), 'side_margin', 'wide >=520px pane allows side_margin');
});

test('V2-P5-FLOW-01: 3-tier queue depth backpressure collapses read-only bursts to summary card and folds terminal output to 6 lines', () => {
  const flow = loadFlowControllerModule();

  // Tier 0 (<=2): smooth
  const t0 = flow.resolveQueueBackpressureTier(2);
  assert.equal(t0.tier, 0);
  assert.equal(t0.speedMul, 1);
  assert.equal(t0.skipTransitionGaps, false);

  // Tier 1 (3..6): dynamic speedup + skip transition gaps
  const t1 = flow.resolveQueueBackpressureTier(5);
  assert.equal(t1.tier, 1);
  assert.ok(t1.speedMul < 0.5);
  assert.equal(t1.skipTransitionGaps, true);
  assert.equal(t1.collapseReadOnly, false);

  // Tier 2 (>6): collapses contiguous read-only bursts into single live summary card & jumps straight to latest edit/error/terminal
  const burst = [];
  for (let i = 1; i <= 8; i++) {
    burst.push({ id: `read-${i}`, seq: i, sceneType: 'inspect', kind: 'code', file: `src/mod${i}.mjs`, afterLines: [`line ${i}`] });
  }
  burst.push({ id: 'edit-9', seq: 9, sceneType: 'edit', kind: 'code', file: 'src/core.mjs', beforeLines: ['a'], afterLines: ['b'] });
  burst.push({ id: 'term-10', seq: 10, sceneType: 'terminal', kind: 'terminal', file: 'npm test', status: 'done', afterLines: ['$ npm test', '✓ pass'] });

  const bp = flow.applyBurstBackpressure([], burst, { maxPending: 12 });
  assert.equal(bp.tierInfo.tier, 2);
  assert.equal(bp.collapsedCount, 8, 'all 8 contiguous read-only scenes must collapse');
  assert.equal(bp.queue.length, 3, 'summary card + latest edit + latest terminal result');
  assert.equal(bp.queue[0].summary, '已扫描 8 个文件');
  assert.equal(bp.queue[0].stats.collapsedCount, 8);
  assert.equal(bp.queue[1].id, 'edit-9');
  assert.equal(bp.queue[2].id, 'term-10');

  // Inline terminal 6-line collapsible fold/expand
  const termLines = ['$ node --test', 'l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', '✓ 28 pass'];
  const folded = flow.partitionTerminalLines(termLines, 6, false);
  assert.equal(folded.collapsible, true);
  assert.equal(folded.visibleLines.length, 6);
  assert.equal(folded.hiddenCount, 3);
  assert.equal(folded.visibleLines[0], '$ node --test', 'must preserve command prompt line');
  assert.equal(folded.visibleLines[5], '✓ 28 pass', 'must preserve latest result line');
  const expanded = flow.partitionTerminalLines(termLines, 6, true);
  assert.equal(expanded.visibleLines.length, 9);
  assert.equal(expanded.hiddenCount, 0);
});

test('V2-P5-SCROLL-01: Sticky Auto-Scroll lock (32px tolerance + rAF programmatic guard) pauses auto-scroll & subagent auto-switch on scroll-up', () => {
  const flow = loadFlowControllerModule();
  const rafQueue = [];
  const stateChanges = [];
  const ctrl = flow.createStickyScrollController({
    tolerancePx: 32,
    scheduleRaf: (fn) => rafQueue.push(fn),
    onStateChange: (st) => stateChanges.push(st),
  });

  // 1) Programmatic scroll must NEVER trigger false scroll-up pause while rAF guard is active
  ctrl.scrollToBottom(() => {
    ctrl.onScroll({ scrollHeight: 1200, scrollTop: 200, clientHeight: 400 });
  });
  assert.equal(ctrl.isPaused(), false, 'scroll events during programmatic scroll must be ignored');
  while (rafQueue.length > 0) rafQueue.shift()();

  // 2) Within 32px bottom tolerance stays live
  ctrl.onScroll({ scrollHeight: 1200, scrollTop: 775, clientHeight: 400 }); // 25px from bottom
  assert.equal(ctrl.isPaused(), false);
  assert.equal(ctrl.shouldPauseSubagentAutoSwitch(), false);

  // 3) User scrolls up (>32px from bottom) -> pauses auto-scroll AND pauses subagent auto camera switch!
  ctrl.onScroll({ scrollHeight: 1200, scrollTop: 500, clientHeight: 400 });
  assert.equal(ctrl.isPaused(), true);
  assert.equal(ctrl.shouldPauseSubagentAutoSwitch(), true, 'subagent auto-switch must pause while user reads history');

  // 4) Incoming events accumulate badge count (+N)
  ctrl.recordPausedIncoming(2);
  ctrl.recordPausedIncoming(3);
  assert.equal(ctrl.getState().pausedNewCount, 5);

  // 5) Clicking "↓ 回到实时 (+5)" resumes live scroll and clears badge
  let jumpedBottom = false;
  ctrl.resumeLive(() => { jumpedBottom = true; });
  assert.equal(jumpedBottom, true);
  assert.equal(ctrl.isPaused(), false);
  assert.equal(ctrl.shouldPauseSubagentAutoSwitch(), false);
  assert.equal(ctrl.getState().pausedNewCount, 0);
  assert.ok(stateChanges.some((s) => s.scrollPaused && s.pausedNewCount === 5));
});

test('V2-P5-SEMANTIC-01: pet-stage-fx mounts in bottom_dock by default, reacts only to real milestones (<1.8s), and freezes anchor on cross-file glide', async () => {
  const { policy } = loadPetDisplayPolicyModule();

  // 1) Pure milestone classifier: routine reads stay calm; real milestones trigger bounded <1.8s reactions
  const readReaction = policy.classifySceneMilestone({ file: 'src/a.mjs', sceneType: 'inspect' });
  assert.equal(readReaction.trigger, false, 'routine inspect must keep calm low-distraction posture');
  const passReaction = policy.classifySceneMilestone({ file: 'npm test', sceneType: 'terminal', status: 'done', stats: { exitCode: 0 } });
  assert.equal(passReaction.trigger, true);
  assert.equal(passReaction.kind, 'celebrate');
  assert.ok(passReaction.durationMs > 0 && passReaction.durationMs < 1800);
  const errReaction = policy.classifySceneMilestone({ file: 'src/fail.mjs', sceneType: 'error' });
  assert.equal(errReaction.trigger, true);
  assert.equal(errReaction.kind, 'error');
  assert.ok(errReaction.durationMs < 1800);
  const relayReaction = policy.classifySceneMilestone({ file: 'src/lib.rs', sceneType: 'edit', isRelay: true, relayChanged: true, relayTarget: '@rust' });
  assert.equal(relayReaction.trigger, true);
  assert.equal(relayReaction.kind, 'handoff');
  assert.ok(relayReaction.durationMs < 1800);

  // 2) Full VM mount of extensions/pet-stage-fx/index.js to verify bottom_dock mount + scene:done + cross-file anchor freeze
  const listeners = new Map();
  const makeNode = (tag = 'div') => ({
    tagName: tag.toUpperCase(),
    className: '',
    children: [],
    dataset: {},
    style: { setProperty() {} },
    classList: {
      _set: new Set(),
      add(...xs) { xs.forEach((x) => this._set.add(x)); },
      remove(...xs) { xs.forEach((x) => this._set.delete(x)); },
      toggle(x, f) { if (f === undefined) { if (this._set.has(x)) this._set.delete(x); else this._set.add(x); } else if (f) this._set.add(x); else this._set.delete(x); },
      contains(x) { return this._set.has(x); },
    },
    clientWidth: 88,
    clientHeight: 58,
    appendChild(child) { this.children.push(child); child.parentNode = this; return child; },
    remove() {},
    addEventListener() {},
    setAttribute() {},
    querySelector() { return null; },
    getBoundingClientRect() { return { top: 0, left: 0, width: this.clientWidth, height: this.clientHeight, right: this.clientWidth, bottom: this.clientHeight }; },
    getContext() {
      return {
        setTransform() {}, clearRect() {}, save() {}, restore() {}, translate() {}, scale() {},
        beginPath() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {}, closePath() {},
        createLinearGradient() { return { addColorStop() {} }; },
        measureText(t) { return { width: String(t).length * 7 }; },
        fillText() {},
      };
    },
  });

  const overlayRoot = makeNode('div');
  const dockRoot = makeNode('div');
  const controlsRoot = makeNode('div');
  const dockStatusCalls = [];
  const petEvents = [];
  let mountedPetDef = null;

  const sandbox = {
    Math, Date, Number, String, Boolean, Array, Object, Set, Map, JSON, RegExp, Error, Promise,
    parseInt, parseFloat, isNaN, isFinite, encodeURIComponent,
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    performance: { now: () => 1000 },
    localStorage: { getItem: () => null, setItem() {} },
    document: {
      hidden: false,
      createElement: (tag) => makeNode(tag),
      addEventListener() {},
      removeEventListener() {},
    },
    window: null,
    globalThis: null,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    LiveCanvasPetRegistry: {
      has: () => true,
      get: () => mountedPetDef,
      list: () => [mountedPetDef],
      categories: () => [{ id: 'all', label: 'All', pets: [mountedPetDef] }],
      getVariant: () => ({ id: 'gemini-neon', name: 'Gemini Neon', shortName: 'Neon', accent: '#60a5fa', accentLight: '#2563eb', icon: '✦' }),
      resolveAlias: () => ({ id: 'sprite-hero', variant: 'gemini-neon' }),
      onRegister: () => () => {},
      draw: { drawSparkStar() {} },
    },
    LiveCanvasHost: {
      registerExtension(ext) {
        ext.mount({
          getOverlayRoot: () => overlayRoot,
          getDockRoot: () => dockRoot,
          getControlsRoot: () => controlsRoot,
          getViewport: () => ({ el: overlayRoot, width: 380, height: 520, rowHeight: 32 }),
          getLayoutInfo: () => ({ width: 380, height: 610, viewportWidth: 380, viewportHeight: 520, dockWidth: 88, dockHeight: 58, dockCollapsed: false }),
          getTheme: () => 'dark',
          setDockActive() {},
          setDockStatus(p) { dockStatusCalls.push(p); },
          measureSlot: () => ({ x: 120, y: 180, rowTop: 164, rowHeight: 32, rowY: 180, rowLeft: 56, rowRight: 340, text: 'x' }),
          on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, []); listeners.get(ev).push(fn); return () => {}; },
          registerDisplayToggle: () => ({ set() {}, get: () => true }),
          registerDisplayChoice: () => ({ set() {}, get: () => 'bottom_dock' }),
          getExtPrefs: async () => ({ rev: 0, prefs: {} }),
          setExtPrefs: async () => ({ rev: 1 }),
          listCustomBundles: async () => [],
          notifyPopoverOpen() {},
          setStore() {},
          getStore() { return null; },
        });
      },
    },
  };
  mountedPetDef = {
    id: 'sprite-hero',
    name: 'Sprite Hero',
    shortName: 'Hero',
    accent: '#60a5fa',
    accentLight: '#2563eb',
    icon: '✦',
    variants: [{ id: 'gemini-neon', name: 'Gemini Neon', shortName: 'Neon', accent: '#60a5fa' }],
    createState: (pos) => ({ pos: { ...pos } }),
    computeAnchor: (target) => ({ x: target.x, y: target.y, lookX: target.x, lookY: target.y }),
    step() {},
    render() {},
    onEvent(_st, evName, payload) { petEvents.push({ evName, payload }); },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  for (const rel of ['core/specs-bundle.js', 'core/display-policy.js', 'core/perch-solver.js', 'core/companion-fsm.js', 'index.js']) {
    const src = fs.readFileSync(path.join(ROOT, 'extensions', 'pet-stage-fx', rel), 'utf8');
    vm.runInNewContext(src, sandbox, { filename: rel });
  }
  // Allow async pullSharedPrefs -> FSM HYDRATE microtask to settle
  await new Promise((r) => setImmediate(r));

  // Canvas must mount into bottom dockRoot by default (0 children in overlayRoot => 0px occlusion over code!)
  assert.equal(dockRoot.children.length, 1, 'pet canvas must mount in bottom dockRoot by default');
  assert.equal(overlayRoot.children.length, 0, 'overlayRoot over code must remain empty in default bottom_dock mode');
  assert.equal(dockRoot.children[0].classList.contains('is-docked'), true);

  // Trigger scene:start -> routine inspect scene:done must NOT emit celebratory 'done' milestone
  (listeners.get('scene:start') || []).forEach((fn) => fn({ file: 'a.mjs', sceneType: 'inspect', isInspect: true, phase: 'reading' }));
  petEvents.length = 0;
  (listeners.get('scene:done') || []).forEach((fn) => fn({ file: 'a.mjs', sceneType: 'inspect' }));
  assert.equal(petEvents.some((e) => e.evName === 'done'), false, 'routine inspect must not spam done reaction');

  // Trigger real milestone (test all-green) -> MUST fire 'done' with milestone metadata
  (listeners.get('scene:done') || []).forEach((fn) => fn({ file: 'npm test', sceneType: 'terminal', status: 'done', stats: { exitCode: 0 } }));
  const milestoneDone = petEvents.find((e) => e.evName === 'done');
  assert.ok(milestoneDone, 'test all-green milestone must trigger pet done reaction');
  assert.equal(milestoneDone.payload.milestone.kind, 'celebrate');

  // Cross-file glide -> triggers glide with isSameFile=false cleanly
  (listeners.get('window:glide') || []).forEach((fn) => fn({ isSameFile: false, file: 'b.mjs' }));
  assert.ok(petEvents.some((e) => e.evName === 'glide' && e.payload.isSameFile === false));
});

test('V2-P5-C7-01: host-runtime backs up corrupt JSON before fallback, never degrades atomic write to direct truncate, and enforces SSE cap (32) + backpressure drop', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-p5-c7-'));
  try {
    // 1) Corrupt JSON in extPrefs -> renamed to *.corrupt-<ts>.json before falling back to empty defaults
    const prefsFile = path.join(tmpDir, 'ext_prefs_sample.json');
    fs.writeFileSync(prefsFile, '{broken_json_payload', 'utf8');
    const store = createExtPrefsStore(tmpDir);
    const rec = store.read('sample', { bypassCache: true });
    assert.deepEqual(rec.prefs, {}, 'corrupt prefs must fall back cleanly to default empty object');
    assert.equal(fs.existsSync(prefsFile), false, 'original corrupt file should be moved aside as backup');
    const backups = fs.readdirSync(tmpDir).filter((f) => /^ext_prefs_sample\.corrupt-\d+.*\.json$/.test(f));
    assert.equal(backups.length, 1, 'corrupt JSON must be backed up to *.corrupt-<ts>.json');
    assert.equal(fs.readFileSync(path.join(tmpDir, backups[0]), 'utf8'), '{broken_json_payload');

    // Direct helper check
    const rawCorrupt = path.join(tmpDir, 'state.json');
    fs.writeFileSync(rawCorrupt, 'NOT_JSON', 'utf8');
    const res = readJsonWithCorruptBackup(rawCorrupt, { ok: 'fallback' });
    assert.equal(res.ok, false);
    assert.equal(res.corrupt, true);
    assert.deepEqual(res.data, { ok: 'fallback' });
    assert.ok(res.backupPath && fs.existsSync(res.backupPath));

    // 2) Atomic write NEVER degrades to truncated direct write on persistent rename failure
    const targetFile = path.join(tmpDir, 'important.json');
    const originalContent = JSON.stringify({ safe: true, rev: 7 }, null, 2);
    fs.writeFileSync(targetFile, originalContent, 'utf8');
    assert.throws(
      () => writeJsonAtomic(targetFile, { safe: false, rev: 8 }, 0o600, {
        maxAttempts: 2,
        renameSync: () => {
          const err = new Error('simulated lock');
          err.code = 'EBUSY';
          throw err;
        },
      }),
      /simulated lock/,
      'writeJsonAtomic must throw instead of silently degrading to direct truncate write'
    );
    assert.equal(fs.readFileSync(targetFile, 'utf8'), originalContent, 'existing target file must remain 100% untouched on atomic rename failure');
    const leftoverTmp = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftoverTmp.length, 0, 'temp file must be cleaned up on atomic rename failure');

    // 3) Loopback bridge enforces Host header validation (DNS rebinding guard) + SSE cap (32) + backpressure slow-client eviction
    assert.equal(MAX_SSE_CLIENTS, 32);
    const bridge = startLoopbackBridge({
      dataDir: tmpDir,
      maxSseClients: 3, // test cap cleanly with 3 connections (clamped <= MAX_SSE_CLIENTS=32)
      sseBackpressureTimeoutMs: 60,
      maxSseBufferedBytes: 128,
      dispatch: ({ pathname }) => {
        if (pathname === '/api/presence') {
          return { status: 200, contentType: 'application/json', body: JSON.stringify({ canvasOpen: true }) };
        }
        return null;
      },
    });
    const openReqs = [];
    try {
      const info = await bridge.ready;
      // DNS rebinding Host header rejection
      const badHostStatus = await new Promise((resolve, reject) => {
        const req = http.request({
          hostname: '127.0.0.1',
          port: info.port,
          path: `/api/presence?token=${info.token}`,
          method: 'GET',
          headers: { Host: 'evil.example.com' },
        }, (res) => {
          res.resume();
          resolve(res.statusCode);
        });
        req.on('error', reject);
        req.end();
      });
      assert.equal(badHostStatus, 403, 'non-loopback Host header must be rejected with 403 bad_host');

      // Open 3 SSE clients up to cap -> 4th must get 503 sse_client_limit_reached
      const openSse = () => new Promise((resolve, reject) => {
        const req = http.get(`${info.url}/api/events?token=${info.token}`, (res) => {
          openReqs.push({ req, res });
          resolve(res.statusCode);
        });
        req.on('error', reject);
      });
      assert.equal(await openSse(), 200);
      assert.equal(await openSse(), 200);
      assert.equal(await openSse(), 200);
      assert.equal(bridge.getSseClientCount(), 3);

      const fourthStatus = await openSse();
      assert.equal(fourthStatus, 503, 'SSE connection exceeding cap must receive 503');

      // Verify slow/paused client triggers backpressure eviction when broadcasting large payload
      const stalledClient = openReqs[0].res;
      stalledClient.pause();
      const bigPayload = { blob: 'x'.repeat(256 * 1024) };
      for (let i = 0; i < 6; i++) {
        bridge.broadcast('presence', bigPayload);
      }
      await new Promise((r) => setTimeout(r, 140));
      assert.ok(bridge.getSseClientCount() < 3, 'backpressured slow SSE client must be evicted');
    } finally {
      for (const { req, res } of openReqs) {
        try { res.destroy(); } catch {}
        try { req.destroy(); } catch {}
      }
      await bridge.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
