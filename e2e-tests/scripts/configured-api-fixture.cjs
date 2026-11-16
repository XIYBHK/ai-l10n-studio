const fs = require('node:fs');
const path = require('node:path');

function seedConfiguredApi(fixture) {
  if (process.env.TAURI_E2E_USE_CONFIGURED_API !== '1') return;
  const home = path.join(process.env.APPDATA, 'com.potranslator.gui');
  const config = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
  const profile = config.modelProviders.find((provider) => {
    const endpoint = new URL(provider.baseUrl);
    return (
      endpoint.origin === 'https://api.deepseek.com' &&
      ['', '/', '/v1', '/v1/'].includes(endpoint.pathname) &&
      !endpoint.search &&
      !endpoint.hash &&
      provider.api === 'openai-completions'
    );
  });
  if (!profile) throw new Error('Live test requires an existing official DeepSeek profile');
  const secrets = JSON.parse(fs.readFileSync(path.join(home, 'config.secrets.json'), 'utf8'));
  if (!secrets.provider_keys?.[profile.id]) throw new Error('Configured provider has no saved key');
  const directory = path.join(fixture.directory, '.config', 'com.potranslator.gui');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, 'config.json'),
    JSON.stringify({
      ...config,
      modelProviders: [
        {
          ...profile,
          catalogProviderId: null,
          models: [
            {
              id: 'deepseek-flash',
              name: null,
              contextWindow: null,
              maxTokens: 1024,
            },
          ],
        },
      ],
      defaultModel: { providerId: profile.id, modelId: 'deepseek-flash' },
      useTranslationMemory: false,
      systemPrompt: null,
      batchSize: 2,
      timeoutSeconds: 60,
    })
  );
  fs.writeFileSync(
    path.join(directory, 'config.secrets.json'),
    JSON.stringify({
      provider_keys: { [profile.id]: secrets.provider_keys[profile.id] },
    })
  );
  fs.writeFileSync(
    fixture.poPath,
    'msgid ""\nmsgstr ""\n"Language: zh-CN\\n"\n\n' +
      'msgid "Settings"\nmsgstr ""\n\nmsgid "Save file"\nmsgstr ""\n'
  );
}

module.exports = { seedConfiguredApi };
