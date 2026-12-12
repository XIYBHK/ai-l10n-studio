'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { batchTranslations } = require('../fixtures/desktop-workflow.cjs');

const model = 'desktop-stub';
const key = 'desktop-test-key';
const suggestions = [
  ['Translate the source from scratch.', '保持工作区整洁。'],
  ['Polish the draft for natural tone', '请保持工作区整洁。'],
  ['Make the draft more concise', '整理工作区。'],
  ['Bring the draft into line', '请整理工作区。'],
];

async function complete(request, requests) {
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, 'Bearer ' + key);
  let text = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    text += chunk;
    assert.ok(text.length < 1_000_000, 'Unexpectedly large request to the desktop stub');
  }
  const body = JSON.parse(text);
  assert.equal(body.model, model);
  const payload = JSON.parse(body.messages.at(-1).content.split('\n').at(-1));
  if (Array.isArray(payload.entries)) {
    const sources = payload.entries.map((entry) => entry.text);
    const translations = payload.entries.map((entry) => {
      const source = entry.text;
      assert.ok(batchTranslations.has(source), 'Unexpected batch source: ' + source);
      return { id: entry.id, translation: batchTranslations.get(source) };
    });
    requests.push({ kind: 'batch', sources });
    return JSON.stringify(translations);
  }

  const match = suggestions.find(([instruction]) => body.messages[0].content.includes(instruction));
  assert.ok(match, 'Missing single-entry mode instruction');
  assert.equal(payload.source, 'Keep workspace tidy.');
  assert.equal(payload.context, 'polish');
  assert.equal(payload.currentTarget, '整理工作区。');
  requests.push({ kind: 'assist', instruction: match[0] });
  return match[1];
}

async function startStub() {
  const requests = [];
  const errors = [];
  const server = http.createServer(async (request, response) => {
    try {
      const content = await complete(request, requests);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        })
      );
    } catch (error) {
      errors.push(error);
      response.writeHead(400, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
  return {
    baseUrl,
    requests,
    errors,
    async close() {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
      assert.equal(server.listening, false, 'Stub port still listening');
    },
  };
}

function seedPreferences(home, baseUrl, { configured = true } = {}) {
  const write = (name, data) => {
    const file = path.join(home, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  };
  write('config.json', {
    modelProviders: configured
      ? [
          {
            id: model,
            displayName: 'Desktop test model',
            api: 'openai-completions',
            baseUrl,
            proxy: null,
            models: [
              { id: model, name: 'Desktop test model', contextWindow: 4096, maxTokens: 1024 },
            ],
            catalogProviderId: null,
          },
        ]
      : [],
    defaultModel: configured ? { providerId: model, modelId: model } : null,
    useTranslationMemory: false,
    batchSize: 10,
    timeoutSeconds: 10,
  });
  write('config.secrets.json', { provider_keys: configured ? { [model]: key } : {} });
  write('app-settings.json', {
    autoCheckUpdates: false,
    language: 'zh-CN',
    preferences: {
      autoSave: false,
      notifications: { enabled: false, onComplete: false, onError: false, onProgress: false },
    },
  });
}

module.exports = { startStub, seedPreferences };
