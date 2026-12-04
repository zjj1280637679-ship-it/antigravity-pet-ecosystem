#!/usr/bin/env node
/**
 * Antigravity Ecosystem Governance — Automated Visual & Sidecar QA Gate (v2.0.0)
 *
 * Upgrades M-10 from `manual_only` -> `automated_live` (`verified`).
 * Strictly READ-ONLY across all 4 UI/Sidecar plugin repositories:
 *   - antigravity-desktop-pet
 *   - antigravity-stage-fx
 *   - antigravity-pet-director
 *   - antigravity-live-canvas
 *
 * Automated Assertions:
 *   1. Dark-theme `!important` body background override (anti-preload.js #fafafa flash)
 *      in all 3 daemon sidecars + dark theme CSS tokens in live-canvas
 *   2. Responsive narrow Aux-Pane breakpoints (<= 760px and <= 540px) + Aux-Pane entrypoint
 *   3. Zero external CDN <script src="https?://..."> / <link href="https?://..."> tags
 *   4. Inline <script> blocks across all UI HTMLs (and live-canvas app.js) parse cleanly via new Function(...)
 *   5. Offline banner + opt-in autoLaunchDaemon controls present in all 3 daemon sidecars
 *   6. Non-stacking shadow/FX capability checks (shadowMode in desktop-pet UI, actorFxPolicy in stage-fx UI)
 *
 * Writes: ecosystem-governance/visual-qa-report.json (UTF-8 no BOM)
 * Exit 0 ONLY on 100% pass; exit 1 on any violation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripCommentsLexical } from './tools/lexical-strip.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const GOVERNANCE_DIR = __dirname;
const WORKSPACE_ROOT = path.resolve(GOVERNANCE_DIR, '..');
const REPORT_PATH = path.join(GOVERNANCE_DIR, 'visual-qa-report.json');

function hexLuminance(hexStr) {
  const clean = hexStr.replace(/^#/, '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length !== 6 || !/^[0-9a-f]{6}$/i.test(full)) return null;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function hasGenuineDarkImportantBg(codeText) {
  const re = /background(?:-color)?\s*:\s*([^;}{]*#[0-9a-f]{3,6}[^;}{]*!important)/gi;
  let m;
  let foundAnyImportantBg = false;
  let foundDark = false;
  let foundLightOverride = false;
  while ((m = re.exec(codeText)) !== null) {
    foundAnyImportantBg = true;
    const hexes = m[1].match(/#[0-9a-f]{3,6}\b/gi) || [];
    for (const h of hexes) {
      const luma = hexLuminance(h);
      if (luma !== null) {
        if (luma < 64) foundDark = true;
        if (luma >= 180) foundLightOverride = true;
      }
    }
  }
  return { ok: foundAnyImportantBg && foundDark && !foundLightOverride, foundDark, foundLightOverride };
}

function readText(relPath) {
  const abs = path.join(WORKSPACE_ROOT, relPath);
  if (!fs.existsSync(abs)) return { exists: false, text: '', abs };
  return { exists: true, text: fs.readFileSync(abs, 'utf8'), abs };
}

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script(?![^>]*\bsrc\s*=)(?![^>]*\btype\s*=\s*["']application\/json["'])[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  let idx = 0;
  while ((m = re.exec(html)) !== null) {
    idx++;
    const code = m[1];
    if (code.trim().length > 0) {
      scripts.push({ index: idx, code });
    }
  }
  return scripts;
}

function findExternalCdnTags(html) {
  const hits = [];
  const scriptSrcRe = /<script\b[^>]*\bsrc\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  const linkHrefRe = /<link\b[^>]*\bhref\s*=\s*["'](https?:\/\/[^"']+)["'][^>]*>/gi;
  let m;
  while ((m = scriptSrcRe.exec(html)) !== null) hits.push(`script:${m[1]}`);
  while ((m = linkHrefRe.exec(html)) !== null) hits.push(`link:${m[1]}`);
  return hits;
}

function validateJsSyntax(code) {
  try {
    // eslint-disable-next-line no-new-func
    new Function(code);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function extractMaxWidthBreakpoints(text) {
  const bps = [];
  const re = /@media[^{]*max-width\s*:\s*(\d+)px/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    bps.push(Number(m[1]));
  }
  return bps;
}

function runSuite() {
  const results = [];

  const daemonSidecars = [
    {
      id: 'desktop-pet',
      dir: 'antigravity-desktop-pet',
      sidecarJson: 'antigravity-desktop-pet/sidecars/canvas/sidecar.json',
      sidecarMain: 'antigravity-desktop-pet/sidecars/canvas/main.mjs',
      htmlFiles: ['antigravity-desktop-pet/ui/settings.html', 'antigravity-desktop-pet/ui/stage.html'],
      catalogFile: 'antigravity-desktop-pet/specs/desktop-pet-catalog.json',
      nonStackingTokens: ['shadowMode', 'shadowModes', 'stage_pedestal'],
      catalogTokens: ['character_only', 'stage_pedestal'],
      nonStackingLabel: 'shadowMode non-stacking pedestal/shadow controls',
    },
    {
      id: 'stage-fx',
      dir: 'antigravity-stage-fx',
      sidecarJson: 'antigravity-stage-fx/sidecars/canvas/sidecar.json',
      sidecarMain: 'antigravity-stage-fx/sidecars/canvas/main.mjs',
      htmlFiles: ['antigravity-stage-fx/ui/settings.html', 'antigravity-stage-fx/ui/stage.html'],
      nonStackingTokens: ['actorFxPolicy', 'character_only', 'stage_enhanced'],
      nonStackingLabel: 'actorFxPolicy non-stacking FX composition controls',
    },
    {
      id: 'pet-director',
      dir: 'antigravity-pet-director',
      sidecarJson: 'antigravity-pet-director/sidecars/canvas/sidecar.json',
      sidecarMain: 'antigravity-pet-director/sidecars/canvas/main.mjs',
      htmlFiles: ['antigravity-pet-director/ui/console.html'],
      nonStackingTokens: ['btnLaunchPillars', '/api/launch-pillars'],
      nonStackingLabel: 'one-click launch-pillars orchestration control',
    },
  ];

  for (const target of daemonSidecars) {
    const violations = [];
    const metrics = {
      sidecarEntrypointOk: false,
      darkImportantOverrideOk: false,
      breakpointsPx: [],
      cdnHits: [],
      inlineScriptsParsed: 0,
      offlineBannerOk: false,
      autoLaunchControlOk: false,
      capabilityTokensMatched: [],
    };

    // 1. sidecar.json Aux-Pane entrypoint
    const sj = readText(target.sidecarJson);
    if (!sj.exists) {
      violations.push(`Missing ${target.sidecarJson}`);
    } else if (!sj.text.includes('SIDECAR_UI_ENTRYPOINT_AUX_PANE')) {
      violations.push(`${target.sidecarJson} does not declare SIDECAR_UI_ENTRYPOINT_AUX_PANE`);
    } else {
      metrics.sidecarEntrypointOk = true;
    }

    // 2. sidecars/canvas/main.mjs checks: !important dark override (luma < 64, no light flash), breakpoints <=760 & <=540, offline banner, autoLaunchDaemon
    const sm = readText(target.sidecarMain);
    if (!sm.exists) {
      violations.push(`Missing ${target.sidecarMain}`);
    } else {
      const smCode = stripCommentsLexical(sm.text, '.mjs');
      const bgCheck = hasGenuineDarkImportantBg(smCode);
      const hasDarkBgImportant =
        bgCheck.ok && /overflow-x\s*:\s*hidden\s*!important/i.test(smCode);
      metrics.darkImportantOverrideOk = hasDarkBgImportant;
      if (!hasDarkBgImportant) {
        const reason = bgCheck.foundLightOverride
          ? 'contains light-color !important background override (luma >= 180, white-flash risk!)'
          : 'missing dark-theme (luma < 64) !important body background / overflow-x override';
        violations.push(`${target.sidecarMain} ${reason}`);
      }

      const bps = extractMaxWidthBreakpoints(sm.text);
      metrics.breakpointsPx = [...new Set(bps)].sort((a, b) => b - a);
      const has760 = bps.some((px) => px <= 760);
      const has540 = bps.some((px) => px <= 540);
      if (!has760 || !has540) {
        violations.push(
          `${target.sidecarMain} missing narrow Aux-Pane responsive breakpoints (need <=760px and <=540px, found [${metrics.breakpointsPx.join(',')}])`
        );
      }

      const hasOfflineBanner =
        /(?:offline|离线)/i.test(sm.text) && /\/api\/sidecar-launch/.test(sm.text);
      metrics.offlineBannerOk = hasOfflineBanner;
      if (!hasOfflineBanner) {
        violations.push(`${target.sidecarMain} missing offline banner or /api/sidecar-launch action`);
      }

      const hasAutoLaunch =
        /autoLaunchDaemon/.test(sm.text) && /\/api\/sidecar-prefs/.test(sm.text);
      metrics.autoLaunchControlOk = hasAutoLaunch;
      if (!hasAutoLaunch) {
        violations.push(`${target.sidecarMain} missing opt-in autoLaunchDaemon & /api/sidecar-prefs control`);
      }

      const smCdn = findExternalCdnTags(sm.text);
      if (smCdn.length > 0) {
        metrics.cdnHits.push(...smCdn);
        violations.push(`${target.sidecarMain} embeds external CDN tags: ${smCdn.join(', ')}`);
      }
    }

    // 3. HTML checks: zero CDN, inline JS syntax via new Function, non-stacking / capability controls
    let combinedHtml = '';
    for (const hf of target.htmlFiles) {
      const hr = readText(hf);
      if (!hr.exists) {
        violations.push(`Missing ${hf}`);
        continue;
      }
      combinedHtml += '\n' + hr.text;

      const cdn = findExternalCdnTags(hr.text);
      if (cdn.length > 0) {
        metrics.cdnHits.push(...cdn);
        violations.push(`${hf} contains external CDN tags: ${cdn.join(', ')}`);
      }

      const scripts = extractInlineScripts(hr.text);
      if (scripts.length === 0) {
        violations.push(`${hf} has 0 inline <script> blocks`);
      }
      for (const sc of scripts) {
        const syn = validateJsSyntax(sc.code);
        if (!syn.ok) {
          violations.push(`${hf} inline <script>#${sc.index} syntax error: ${syn.error}`);
        } else {
          metrics.inlineScriptsParsed++;
        }
      }
    }

    for (const tok of target.nonStackingTokens) {
      if (combinedHtml.includes(tok)) {
        metrics.capabilityTokensMatched.push(tok);
      } else {
        violations.push(`${target.id} UI missing ${target.nonStackingLabel} token "${tok}"`);
      }
    }

    if (target.catalogFile && Array.isArray(target.catalogTokens)) {
      const cat = readText(target.catalogFile);
      if (!cat.exists) {
        violations.push(`Missing ${target.catalogFile}`);
      } else {
        for (const tok of target.catalogTokens) {
          if (cat.text.includes(tok)) {
            metrics.capabilityTokensMatched.push(`catalog:${tok}`);
          } else {
            violations.push(`${target.catalogFile} missing ${target.nonStackingLabel} token "${tok}"`);
          }
        }
      }
    }

    results.push({
      plugin: target.id,
      status: violations.length === 0 ? 'PASS' : 'FAIL',
      violationCount: violations.length,
      violations,
      metrics,
    });
  }

  // 4. live-canvas sidecar QA
  {
    const violations = [];
    const sj = readText('antigravity-live-canvas/sidecars/canvas/sidecar.json');
    const html = readText('antigravity-live-canvas/sidecars/canvas/index.html');
    const css = readText('antigravity-live-canvas/sidecars/canvas/styles.css');
    const appJs = readText('antigravity-live-canvas/sidecars/canvas/app.js');

    const metrics = {
      sidecarEntrypointOk: false,
      darkThemeTokensOk: false,
      cdnHits: [],
      appJsParsedOk: false,
      htmlExists: html.exists,
    };

    if (!sj.exists || !sj.text.includes('SIDECAR_UI_ENTRYPOINT_AUX_PANE')) {
      violations.push('live-canvas sidecar.json missing SIDECAR_UI_ENTRYPOINT_AUX_PANE');
    } else {
      metrics.sidecarEntrypointOk = true;
    }

    if (!html.exists) {
      violations.push('Missing antigravity-live-canvas/sidecars/canvas/index.html');
    } else {
      const cdn = findExternalCdnTags(html.text);
      metrics.cdnHits.push(...cdn);
      if (cdn.length > 0) violations.push(`live-canvas index.html contains external CDN tags: ${cdn.join(', ')}`);
      for (const sc of extractInlineScripts(html.text)) {
        const syn = validateJsSyntax(sc.code);
        if (!syn.ok) violations.push(`live-canvas index.html inline script#${sc.index} syntax error: ${syn.error}`);
      }
    }

    if (!css.exists) {
      violations.push('Missing antigravity-live-canvas/sidecars/canvas/styles.css');
    } else {
      const hasDarkTheme =
        /data-lc-theme="dark"/.test(css.text) && /--lc-bg\s*:/.test(css.text);
      metrics.darkThemeTokensOk = hasDarkTheme;
      if (!hasDarkTheme) {
        violations.push('live-canvas styles.css missing dark theme CSS variables (--lc-bg / data-lc-theme="dark")');
      }
    }

    if (!appJs.exists) {
      violations.push('Missing antigravity-live-canvas/sidecars/canvas/app.js');
    } else {
      const syn = validateJsSyntax(appJs.text);
      metrics.appJsParsedOk = syn.ok;
      if (!syn.ok) {
        violations.push(`live-canvas app.js syntax error: ${syn.error}`);
      }
    }

    results.push({
      plugin: 'live-canvas',
      status: violations.length === 0 ? 'PASS' : 'FAIL',
      violationCount: violations.length,
      violations,
      metrics,
    });
  }

  const passed = results.filter((r) => r.status === 'PASS').length;
  const total = results.length;
  const totalViolations = results.reduce((s, r) => s + r.violationCount, 0);
  const overallStatus = passed === total ? 'PASS' : 'FAIL';

  const report = {
    schemaVersion: '2.0.0',
    generatedAt: new Date().toISOString(),
    workspaceRoot: WORKSPACE_ROOT,
    readOnly: true,
    metricId: 'M-10',
    summary: {
      overallStatus,
      passed,
      total,
      totalViolations,
    },
    results,
  };

  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8' });

  console.log('================================================================================');
  console.log(' ANTIGRAVITY ECOSYSTEM GOVERNANCE — VISUAL & SIDECAR QA GATE (M-10 AUTOMATED)');
  console.log('================================================================================');
  for (const r of results) {
    console.log(` ${r.plugin.padEnd(14, ' ')} | ${r.status.padEnd(4, ' ')} | viol=${String(r.violationCount).padStart(2, ' ')}`);
    for (const v of r.violations) {
      console.log(`                | [!]  |   * ${v}`);
    }
  }
  console.log('--------------------------------------------------------------------------------');
  console.log(` VISUAL QA VERDICT : ${overallStatus} (${passed}/${total}, ${totalViolations} violations)`);
  console.log(` REPORT            : ${REPORT_PATH}`);
  console.log('================================================================================');

  process.exit(overallStatus === 'PASS' ? 0 : 1);
}

runSuite();
