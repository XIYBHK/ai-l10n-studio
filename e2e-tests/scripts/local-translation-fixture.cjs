const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

async function startLocalTranslationFixture(fixture) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push(body);
        if (process.env.TAURI_E2E_EVIDENCE_DIR)
          writeJson(path.join(process.env.TAURI_E2E_EVIDENCE_DIR, 'local-requests.json'), requests);
        const payload = JSON.parse(body.messages.at(-1).content.split('\n').at(-1));
        const translate = (entry) => {
          const text = entry.text ?? entry.source;
          const exact = entry.phrase_rules?.find((rule) => rule.source === text);
          if (exact) return exact.translation;
          if (text === 'Save file') return '保存文件';
          if (text.includes('{count}')) return '已处理 {count} 个文件。';
          return text;
        };
        const content = payload.entries
          ? JSON.stringify(
              payload.entries.map((entry) => ({
                id: entry.id,
                translation: translate(entry),
              }))
            )
          : translate(payload);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          })
        );
      } catch (error) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: String(error) } }));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const directory = path.join(fixture.directory, '.config', 'com.potranslator.gui');
    writeJson(path.join(directory, 'config.json'), {
      modelProviders: [
        {
          id: 'local-test',
          displayName: 'Local test',
          api: 'openai-completions',
          baseUrl: `http://127.0.0.1:${server.address().port}`,
          proxy: null,
          models: [{ id: 'local-test', name: 'Local test', contextWindow: 4096, maxTokens: 1024 }],
          catalogProviderId: null,
        },
      ],
      defaultModel: { providerId: 'local-test', modelId: 'local-test' },
      useTranslationMemory: true,
      logLevel: 'info',
      batchSize: 10,
      timeoutSeconds: 10,
      systemPrompt: null,
      logRetentionDays: 7,
      logMaxSize: 128,
      logMaxCount: 8,
      configVersion: 0,
      lastModified: null,
    });
    writeJson(path.join(directory, 'config.secrets.json'), {
      provider_keys: { 'local-test': 'local-test' },
    });
    writeJson(path.join(directory, 'data', 'translation_memory.json'), {
      revision: 1,
      memory: {},
      stats: { total_entries: 0, hits: 0, misses: 0 },
      last_updated: new Date().toISOString(),
    });
    writeJson(path.join(directory, 'data', 'term_library.json'), {
      revision: 1,
      terms: [
        ['zh-Hans', null, '打开库'],
        ['zh-Hans', 'menu', '开启库'],
        ['ja', 'menu', '庫を開く'],
      ].map(([language, context, user_translation]) => ({
        source: 'Open vault',
        user_translation,
        ai_translation: 'old',
        language,
        context,
        frequency: 1,
        created_at: new Date().toISOString(),
      })),
      style_summary: null,
      metadata: {
        total_terms: 3,
        last_term_added: null,
        last_summary_update: null,
        terms_at_last_summary: 0,
      },
    });
    fs.writeFileSync(
      fixture.poPath,
      'msgid ""\nmsgstr ""\n"Language: zh_CN\\n"\n\n#. Toolbar action\nmsgctxt "menu"\nmsgid "Open vault"\nmsgstr ""\n\nmsgctxt "toolbar"\nmsgid "Save file"\nmsgstr ""\n\nmsgid "{count} files processed."\nmsgstr ""\n'
    );
  } catch (error) {
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
  return {
    requests,
    close: async () => {
      if (process.env.TAURI_E2E_EVIDENCE_DIR)
        writeJson(path.join(process.env.TAURI_E2E_EVIDENCE_DIR, 'local-requests.json'), requests);
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

module.exports = { startLocalTranslationFixture };
