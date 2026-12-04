const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createGasEnv } = require('./helpers/gasMock');
const syncProviders = require('../scripts/sync-providers');

const ROOT = path.resolve(__dirname, '..');

test('All built-in PROVIDER_PRESETS origins are covered by appsscript.json urlFetchWhitelist', () => {
  const env = createGasEnv();
  const appsscript = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'appsscript.json'), 'utf8'));
  const whitelist = appsscript.urlFetchWhitelist || [];

  assert.ok(Array.isArray(whitelist) && whitelist.length >= 20, 'whitelist should include curated official providers');

  // Strict HTTPS origin format, no wildcards, no duplicates
  const seen = new Set();
  for (const origin of whitelist) {
    assert.match(origin, /^https:\/\/[^/*\s]+\/$/, 'invalid whitelist origin: ' + origin);
    assert.ok(!seen.has(origin), 'duplicate whitelist origin: ' + origin);
    seen.add(origin);
  }

  const presets = env.ctx.ConfigManager.PROVIDER_PRESETS;
  assert.ok(presets.length >= 10);
  assert.equal(presets[presets.length - 1].id, 'custom');

  for (const preset of presets) {
    if (!preset.baseUrl) continue;
    const origin = syncProviders.toWhitelistOrigin(preset.baseUrl);
    assert.ok(seen.has(origin), `Preset "${preset.id}" origin ${origin} missing from urlFetchWhitelist`);
    assert.ok(preset.defaultModel && preset.defaultModel.length > 0, `Preset "${preset.id}" should have a defaultModel`);
  }

  const deepseek = env.ctx.ConfigManager.getPresetById('deepseek');
  assert.equal(deepseek.baseUrl, 'https://api.deepseek.com');
});

test('sync-providers.resolveFromRegistry prefers models.dev URL and skips deprecated models', () => {
  const manifest = {
    source: 'https://models.dev/api.json',
    presets: [
      {
        id: 'deepseek',
        modelsDevId: 'deepseek',
        name: 'DeepSeek',
        fallbackBaseUrl: 'https://api.deepseek.com/v1',
        preferredModels: ['deepseek-old', 'deepseek-flash'],
        useJsonMode: true
      },
      {
        id: 'openai',
        modelsDevId: 'openai',
        name: 'OpenAI',
        fallbackBaseUrl: 'https://api.openai.com/v1',
        preferredModels: ['gpt-retired'],
        useJsonMode: true
      }
    ],
    whitelistOnlyProviders: [
      { modelsDevId: 'fireworks-ai' }
    ],
    extraWhitelistOrigins: ['https://api.minimaxi.com/']
  };

  const mockRegistry = {
    deepseek: {
      api: 'https://api.deepseek.com/',
      npm: '@ai-sdk/openai-compatible',
      models: {
        'deepseek-old': { status: 'deprecated', release_date: '2025-01-01', cost: { input: 0.1 } },
        'deepseek-flash': { release_date: '2026-10-17', cost: { input: 0.15 } }
      }
    },
    openai: {
      npm: '@ai-sdk/openai',
      models: {
        'gpt-6-luna': { release_date: '2026-09-22', cost: { input: 0.1 } },
        'gpt-6-astra': { release_date: '2026-11-17', cost: { input: 10 } },
        'text-embedding-3-small': { release_date: '2026-11-20', cost: { input: 0.02 } }
      }
    },
    'fireworks-ai': {
      api: 'https://api.fireworks.ai/inference/v1/',
      npm: '@ai-sdk/openai-compatible',
      models: {}
    }
  };

  const out = syncProviders.resolveFromRegistry(manifest, mockRegistry);
  assert.equal(out.presets.length, 3);
  assert.equal(out.presets[0].baseUrl, 'https://api.deepseek.com');
  assert.equal(out.presets[0].defaultModel, 'deepseek-flash');
  assert.equal(out.presets[1].baseUrl, 'https://api.openai.com/v1');
  assert.equal(out.presets[1].defaultModel, 'gpt-6-luna');
  assert.equal(out.presets[2].id, 'custom');
  assert.deepEqual(out.urlFetchWhitelist, [
    'https://api.deepseek.com/',
    'https://api.openai.com/',
    'https://api.fireworks.ai/',
    'https://api.minimaxi.com/'
  ]);
});

test('AIService classifies Apps Script urlFetchWhitelist exception cleanly without retrying', () => {
  const env = createGasEnv();
  env.ctx.ConfigManager.saveConfig({
    api: { baseUrl: 'https://my-private-relay.example.com/v1', model: 'gpt-4o-mini', useJsonMode: true }
  });
  env.ctx.Security.setPrimaryApiKey('sk-test-private-1234', 'https://my-private-relay.example.com/v1');

  env.state.urlFetchHandler = () => {
    throw new Error('Exception: URL is not whitelisted: https://my-private-relay.example.com/v1/chat/completions');
  };

  const conn = env.ctx.AIService.testConnection();
  assert.equal(conn.ok, false);
  assert.equal(conn.code, 'url_not_whitelisted');
  assert.ok(conn.message.includes('白名单'));

  const chatRes = env.ctx.AIService.callChatCompletions([{ role: 'user', content: 'hi' }]);
  assert.equal(chatRes.ok, false);
  assert.equal(chatRes.error.code, 'url_not_whitelisted');
  assert.equal(chatRes.error.retryable, false);

  const modelsRes = env.ctx.AIService.fetchModels();
  assert.equal(modelsRes.ok, false);
  assert.equal(modelsRes.code, 'url_not_whitelisted');
  assert.ok(modelsRes.message.includes('白名单'));
});
