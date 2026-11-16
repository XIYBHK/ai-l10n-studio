import i18n from '../i18n/config';

describe('bundled application translations', () => {
  afterEach(async () => {
    await i18n.changeLanguage('zh-CN');
  });
  it('initializes before rendering and can switch between bundled languages', async () => {
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.t('workspace.title')).toBe('翻译工作台');
    await i18n.changeLanguage('en-US');
    expect(i18n.t('workspace.sourceLabel')).toBe('SOURCE');
    await i18n.changeLanguage('zh-CN');
    expect(i18n.t('workspace.sourceLabel')).toBe('原文');
  });

  it.each([
    ['workspace.entryCount', '1 entry', '2 entries'],
    ['terms.count', '1 term', '2 terms'],
    ['terms.summaryDate', '1 term', '2 terms'],
    ['workspace.editor.charCount', '1 character', '2 characters'],
    ['workspace.list.count', '1 item', '2 items'],
    ['workspace.list.batchTranslate', '1 item', '2 items'],
    ['modelSettings.discovered', '1 model', '2 models'],
    ['modelSettings.unpricedRequests', '1 request', '2 requests'],
    ['messages.memoryImported', '1 memory entry', '2 memory entries'],
    ['messages.builtinLoaded', '1 phrase', '2 phrases'],
    ['entryList.copied', '1 translation entry', '2 translation entries'],
    ['entryList.refining', '1 entry', '2 entries'],
  ])('uses English singular and plural forms for %s', async (key, single, plural) => {
    await i18n.changeLanguage('en-US');
    expect(i18n.t(key, { count: 1, date: 'today' })).toContain(single);
    expect(i18n.t(key, { count: 2, date: 'today' })).toContain(plural);
  });
});
