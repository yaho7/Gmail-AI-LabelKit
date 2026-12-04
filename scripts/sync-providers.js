#!/usr/bin/env node
/**
 * Sync curated AI providers from models.dev (https://models.dev/api.json)
 * into:
 *   1. src/ConfigManager.gs  (PROVIDER_PRESETS block)
 *   2. src/appsscript.json   (urlFetchWhitelist array)
 *
 * Usage:
 *   node scripts/sync-providers.js
 *   node scripts/sync-providers.js --input /path/to/models_dev.json
 *   node scripts/sync-providers.js --check
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(__dirname, 'providers.manifest.json');
const CONFIG_MANAGER_PATH = path.join(ROOT_DIR, 'src', 'ConfigManager.gs');
const APPSSCRIPT_PATH = path.join(ROOT_DIR, 'src', 'appsscript.json');

const BEGIN_MARKER = '  // BEGIN GENERATED PROVIDER_PRESETS (scripts/sync-providers.js)';
const END_MARKER = '  // END GENERATED PROVIDER_PRESETS';

const NON_CHAT_MODEL_RE = /(embed|tts|asr|whisper|image|video|audio|ocr|vision-exp|healthcare|moderation|realtime|translate|detector|voice|rerank|guard)/i;
const FAST_MODEL_RE = /(flash|mini|lite|small|luna|air|turbo)/i;

function parseArgs(argv) {
  const args = { input: null, check: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input' && argv[i + 1]) {
      args.input = argv[++i];
    } else if (argv[i] === '--check') {
      args.check = true;
    }
  }
  return args;
}

function isStaticHttpsUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/^https:\/\/[^\s${}]+$/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function normalizeBaseUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}

function toWhitelistOrigin(rawUrl) {
  if (!isStaticHttpsUrl(rawUrl)) {
    throw new Error('Invalid HTTPS URL for whitelist: ' + rawUrl);
  }
  const u = new URL(rawUrl.trim());
  return u.origin + '/';
}

function isEligibleChatModel(modelId, meta) {
  if (!modelId || modelId.startsWith('~')) return false;
  if (!meta || typeof meta !== 'object') return false;
  if (meta.status === 'deprecated') return false;
  if (NON_CHAT_MODEL_RE.test(modelId)) return false;
  if (meta.modalities) {
    if (Array.isArray(meta.modalities.input) && !meta.modalities.input.includes('text')) return false;
    if (Array.isArray(meta.modalities.output) && !meta.modalities.output.includes('text')) return false;
  }
  return true;
}

function pickDefaultModel(providerEntry, spec) {
  const modelsMap = (providerEntry && providerEntry.models && typeof providerEntry.models === 'object')
    ? providerEntry.models
    : {};
  const preferred = Array.isArray(spec.preferredModels) ? spec.preferredModels : [];

  // 1. Honor ordered preferredModels when present and not deprecated in models.dev
  for (const candidateId of preferred) {
    const meta = modelsMap[candidateId];
    if (meta && meta.status !== 'deprecated') {
      return { model: candidateId, source: 'models.dev (preferred)' };
    }
  }

  // 2. Otherwise auto-pick the best active fast/affordable chat model from models.dev
  const candidates = Object.entries(modelsMap)
    .filter(([id, meta]) => isEligibleChatModel(id, meta))
    .map(([id, meta]) => ({
      id,
      fast: FAST_MODEL_RE.test(id),
      costIn: typeof (meta.cost && meta.cost.input) === 'number' ? meta.cost.input : 999,
      release: String(meta.release_date || '')
    }));

  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      if (a.fast !== b.fast) return a.fast ? -1 : 1;
      const aCheap = a.costIn <= 1.0;
      const bCheap = b.costIn <= 1.0;
      if (aCheap !== bCheap) return aCheap ? -1 : 1;
      if (a.release !== b.release) return b.release.localeCompare(a.release);
      return a.costIn - b.costIn;
    });
    return { model: candidates[0].id, source: 'models.dev (auto)' };
  }

  // 3. Final fallback to first preferredModel if models.dev has no entries
  return { model: preferred[0] || '', source: 'manifest fallback' };
}

function resolveFromRegistry(manifest, registry) {
  const presets = [];
  const whitelistSet = new Set();
  const report = [];

  for (const spec of manifest.presets) {
    const entry = spec.modelsDevId ? registry[spec.modelsDevId] : null;
    if (spec.modelsDevId && !entry) {
      throw new Error('Provider "' + spec.modelsDevId + '" not found in models.dev registry');
    }

    const useModelsDevApi = Boolean(
      entry &&
      isStaticHttpsUrl(entry.api) &&
      (!entry.npm || entry.npm.indexOf('anthropic') === -1)
    );
    const resolvedBaseUrl = normalizeBaseUrl(useModelsDevApi ? entry.api : spec.fallbackBaseUrl);
    if (!isStaticHttpsUrl(resolvedBaseUrl)) {
      throw new Error('Could not resolve valid HTTPS baseUrl for preset "' + spec.id + '"');
    }

    const picked = pickDefaultModel(entry, spec);
    presets.push({
      id: spec.id,
      name: spec.name,
      baseUrl: resolvedBaseUrl,
      defaultModel: picked.model,
      useJsonMode: spec.useJsonMode !== false
    });
    whitelistSet.add(toWhitelistOrigin(resolvedBaseUrl));

    report.push({
      id: spec.id,
      modelsDevId: spec.modelsDevId || '-',
      baseUrl: resolvedBaseUrl,
      urlSource: useModelsDevApi ? 'models.dev' : 'sdk fallback',
      defaultModel: picked.model,
      modelSource: picked.source
    });
  }

  // Always keep trailing Custom preset for users using Tier-2 whitelisted endpoints or self-hosted deployments
  presets.push({
    id: 'custom',
    name: 'Custom OpenAI-Compatible API',
    baseUrl: '',
    defaultModel: '',
    useJsonMode: false
  });

  // Tier-2 whitelist-only providers
  for (const item of (manifest.whitelistOnlyProviders || [])) {
    const entry = item.modelsDevId ? registry[item.modelsDevId] : null;
    if (item.modelsDevId && !entry) {
      throw new Error('Whitelist provider "' + item.modelsDevId + '" not found in models.dev registry');
    }
    const rawUrl = (entry && isStaticHttpsUrl(entry.api)) ? entry.api : item.fallbackOrigin;
    if (!isStaticHttpsUrl(rawUrl)) {
      throw new Error('Could not resolve HTTPS origin for whitelist provider "' + item.modelsDevId + '"');
    }
    whitelistSet.add(toWhitelistOrigin(rawUrl));
  }

  for (const extraOrigin of (manifest.extraWhitelistOrigins || [])) {
    whitelistSet.add(toWhitelistOrigin(extraOrigin));
  }

  return {
    presets,
    urlFetchWhitelist: Array.from(whitelistSet),
    report
  };
}

function escapeSingleQuoted(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function renderPresetsBlock(presets) {
  const lines = [
    BEGIN_MARKER,
    '  var PROVIDER_PRESETS = ['
  ];
  presets.forEach((p, idx) => {
    const comma = idx < presets.length - 1 ? ',' : '';
    lines.push('    {');
    lines.push("      id: '" + escapeSingleQuoted(p.id) + "',");
    lines.push("      name: '" + escapeSingleQuoted(p.name) + "',");
    lines.push("      baseUrl: '" + escapeSingleQuoted(p.baseUrl) + "',");
    lines.push("      defaultModel: '" + escapeSingleQuoted(p.defaultModel) + "',");
    lines.push('      useJsonMode: ' + (p.useJsonMode ? 'true' : 'false'));
    lines.push('    }' + comma);
  });
  lines.push('  ];');
  lines.push(END_MARKER);
  return lines.join('\n');
}

function updateConfigManagerContent(content, presets) {
  const block = renderPresetsBlock(presets);
  const markerRe = /  \/\/ BEGIN GENERATED PROVIDER_PRESETS \(scripts\/sync-providers\.js\)[\s\S]*?  \/\/ END GENERATED PROVIDER_PRESETS/;
  if (markerRe.test(content)) {
    return content.replace(markerRe, block);
  }
  const legacyRe = /  var PROVIDER_PRESETS = \[[\s\S]*?\n  \];/;
  if (!legacyRe.test(content)) {
    throw new Error('Could not locate PROVIDER_PRESETS block in src/ConfigManager.gs');
  }
  return content.replace(legacyRe, block);
}

async function loadRegistry(manifest, inputPath) {
  if (inputPath) {
    return JSON.parse(fs.readFileSync(path.resolve(inputPath), 'utf8'));
  }
  const res = await fetch(manifest.source, {
    headers: { 'User-Agent': 'AI-LabelKit-ProviderSync/1.0' }
  });
  if (!res.ok) {
    throw new Error('Failed to fetch ' + manifest.source + ': HTTP ' + res.status);
  }
  return res.json();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const registry = await loadRegistry(manifest, args.input);
  const { presets, urlFetchWhitelist, report } = resolveFromRegistry(manifest, registry);

  const currentConfigJs = fs.readFileSync(CONFIG_MANAGER_PATH, 'utf8');
  const nextConfigJs = updateConfigManagerContent(currentConfigJs, presets);

  const currentAppsScriptRaw = fs.readFileSync(APPSSCRIPT_PATH, 'utf8');
  const appsScriptObj = JSON.parse(currentAppsScriptRaw);
  appsScriptObj.urlFetchWhitelist = urlFetchWhitelist;
  const nextAppsScriptRaw = JSON.stringify(appsScriptObj, null, 2) + '\n';

  const configChanged = nextConfigJs !== currentConfigJs;
  const appsScriptChanged = nextAppsScriptRaw !== currentAppsScriptRaw;

  if (args.check) {
    if (configChanged || appsScriptChanged) {
      console.error('Provider configuration is out of sync with models.dev:');
      if (configChanged) console.error(' - src/ConfigManager.gs differs');
      if (appsScriptChanged) console.error(' - src/appsscript.json differs');
      process.exit(1);
    }
    console.log('OK: Provider presets and urlFetchWhitelist are in sync (' + presets.length + ' presets, ' + urlFetchWhitelist.length + ' whitelist origins).');
    return;
  }

  if (configChanged) fs.writeFileSync(CONFIG_MANAGER_PATH, nextConfigJs, 'utf8');
  if (appsScriptChanged) fs.writeFileSync(APPSSCRIPT_PATH, nextAppsScriptRaw, 'utf8');

  console.log('Synced from ' + (args.input || manifest.source));
  console.log('Presets (' + presets.length + ', incl. custom):');
  for (const row of report) {
    console.log(
      '  - ' + row.id.padEnd(18) + ' | ' +
      row.baseUrl.padEnd(55) + ' | ' +
      row.defaultModel.padEnd(32) + ' (' + row.urlSource + ', ' + row.modelSource + ')'
    );
  }
  console.log('urlFetchWhitelist origins: ' + urlFetchWhitelist.length);
  console.log('Files updated: ' + [
    configChanged ? 'src/ConfigManager.gs' : null,
    appsScriptChanged ? 'src/appsscript.json' : null
  ].filter(Boolean).join(', ') || '(no changes)');
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[sync-providers] ERROR:', err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  resolveFromRegistry,
  renderPresetsBlock,
  updateConfigManagerContent,
  isStaticHttpsUrl,
  toWhitelistOrigin
};
