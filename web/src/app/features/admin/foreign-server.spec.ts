import {
  EMPTY_FOREIGN_FORM,
  ForeignForm,
  foreignBody,
  foreignErrors,
  foreignUrlValid,
  headerNameAllowed,
  headerTemplateValid,
  modeWarning,
  restoreForeignForm,
} from './foreign-server';

const FILLED: ForeignForm = {
  ...EMPTY_FOREIGN_FORM,
  system: 'wiki',
  foreignUrl: 'https://wiki.corp.local/mcp',
  mode: 'user-secret',
};

describe('foreign server form', () => {
  it.each([
    ['Authorization', true],
    ['authorization', true],
    ['X-Api-Token', true],
    ['Api-Key', true],
    ['Private-Token', true],
    ['Token', false],
    ['Accept', false],
    ['Expect', false],
    ['Proxy-Authorization', false],
    ['Cookie', false],
    ['X-MCP-Credential', false],
    ['X-Forwarded-For', false],
    ['X-Original-URL', false],
    ['X-Request-Id', false],
    ['1Header', false],
    ['X Header', false],
  ])('judges the header name %s as the contracts do: %s', (name, allowed) => {
    expect(headerNameAllowed(name)).toBe(allowed);
  });

  it.each([
    ['Bearer {credential}', true],
    ['{credential}', true],
    ['{scheme} {credential}', true],
    ['Basic {credential}', true],
    ['Token {credential}', true],
    ['', false],
    ['Bearer abc', false],
    ['{credential}:{credential}', false],
    ['{scheme} {scheme} {credential}', false],
    ['Bearer {credential} }', false],
    ['Bearer {credential} {user}', false],
    ['Bearer {credential}\r\nX: y', false],
    ['Bearer {credential} \u00e9', false],
    [`${'a'.repeat(250)}{credential}`, false],
  ])('judges the template %j as the contracts do: %s', (template, valid) => {
    expect(headerTemplateValid(template)).toBe(valid);
  });

  it.each([
    ['https://wiki.corp.local/mcp', true],
    ['http://wiki:8080/mcp', true],
    ['https://wiki.corp.local/mcp?token=1', false],
    ['https://wiki.corp.local/mcp#top', false],
    ['https://user:pass@wiki.corp.local/mcp', false],
    ['ftp://wiki.corp.local/mcp', false],
    ['wiki.corp.local/mcp', false],
  ])('judges the address %s: %s', (url, valid) => {
    expect(foreignUrlValid(url)).toBe(valid);
  });

  it('asks for an identifier, an address and a mode, and preselects no mode', () => {
    expect(EMPTY_FOREIGN_FORM.mode).toBe('');
    expect(Object.keys(foreignErrors(EMPTY_FOREIGN_FORM)).sort()).toEqual([
      'foreignUrl',
      'mode',
      'system',
    ]);
  });

  it('accepts a complete form', () => {
    expect(foreignErrors(FILLED)).toEqual({});
  });

  it('refuses a reserved identifier with its own words', () => {
    expect(foreignErrors({ ...FILLED, system: 'gateway' }).system).toContain('reserved');
    expect(foreignErrors({ ...FILLED, system: 'Wiki' }).system).toContain('lower-case');
  });

  it('wants the plain HTTP option for an http address', () => {
    const form = { ...FILLED, foreignUrl: 'http://wiki:8080/mcp' };
    expect(foreignErrors(form).plain).toContain('Allow plain HTTP');
    expect(foreignErrors({ ...form, allowPlainHttp: true })).toEqual({});
  });

  it('wants the acknowledgement for the mode none, and no header', () => {
    const none: ForeignForm = { ...FILLED, mode: 'none', headerName: 'Cookie' };
    expect(foreignErrors(none).acknowledge).toContain('network isolation');
    expect(foreignErrors(none).headerName).toBeUndefined();
    expect(foreignErrors({ ...none, noneAcknowledged: true })).toEqual({});
  });

  it('checks the header only for a mode that carries a credential', () => {
    expect(foreignErrors({ ...FILLED, headerName: 'Cookie' }).headerName).toContain(
      'Authorization',
    );
    expect(foreignErrors({ ...FILLED, headerTemplate: 'Bearer' }).headerTemplate).toContain(
      '{credential}',
    );
  });

  it('refuses an empty include list, a duplicate, and a prefix with a bad character', () => {
    expect(foreignErrors({ ...FILLED, allTools: false, include: ' \n' }).include).toContain(
      'at least one',
    );
    expect(foreignErrors({ ...FILLED, allTools: false, include: 'a\nb\na' }).include).toContain(
      'once',
    );
    expect(foreignErrors({ ...FILLED, stripPrefix: 'wiki.' }).stripPrefix).toBeDefined();
    expect(foreignErrors({ ...FILLED, allTools: false, include: 'a, b\nc' })).toEqual({});
  });

  it('builds the body from what the administrator decided and nothing else', () => {
    expect(foreignBody(FILLED)).toEqual({
      system: 'wiki',
      foreignUrl: 'https://wiki.corp.local/mcp',
      auth: {
        mode: 'user-secret',
        header: { name: 'Authorization', template: 'Bearer {credential}' },
      },
    });
  });

  it('adds the include list, the prefix and the plain HTTP flag only when chosen', () => {
    expect(
      foreignBody({
        ...FILLED,
        foreignUrl: ' http://wiki:8080/mcp ',
        allowPlainHttp: true,
        allTools: false,
        include: 'wiki_search\nwiki_get,wiki_list',
        stripPrefix: 'wiki_',
        mode: 'service-account',
        headerName: 'X-Api-Token',
        headerTemplate: '{credential}',
      }),
    ).toEqual({
      system: 'wiki',
      foreignUrl: 'http://wiki:8080/mcp',
      allowPlainHttp: true,
      auth: { mode: 'service-account', header: { name: 'X-Api-Token', template: '{credential}' } },
      tools: { include: ['wiki_search', 'wiki_get', 'wiki_list'], stripPrefix: 'wiki_' },
    });
  });

  it('sends the mode none with the acknowledgement and without a header', () => {
    expect(
      foreignBody({ ...FILLED, mode: 'none', noneAcknowledged: true, noneAgentsAllowed: true })
        .auth,
    ).toEqual({ mode: 'none', noneAcknowledged: true, noneAgentsAllowed: true });
    expect(foreignBody({ ...FILLED, mode: 'none', noneAcknowledged: true }).auth).toEqual({
      mode: 'none',
      noneAcknowledged: true,
    });
  });

  it('sends the acknowledgement as the form has it, so the gateway stays the backstop', () => {
    expect(foreignBody({ ...FILLED, mode: 'none', noneAcknowledged: false }).auth).toEqual({
      mode: 'none',
      noneAcknowledged: false,
    });
  });

  it('takes only known keys of the right type from a stored draft', () => {
    expect(restoreForeignForm(null)).toBeNull();
    expect(restoreForeignForm('x')).toBeNull();
    expect(restoreForeignForm({ system: 'wiki' })).toBeNull();
    const restored = restoreForeignForm({
      foreignUrl: 'https://wiki.corp.local/mcp',
      mode: 'password',
      allTools: 'yes',
      noneAcknowledged: 1,
      allowPlainHttp: true,
      system: 7,
      extra: 'dropped',
    });
    expect(restored).toEqual({
      ...EMPTY_FOREIGN_FORM,
      foreignUrl: 'https://wiki.corp.local/mcp',
      allowPlainHttp: true,
    });
    expect(restoreForeignForm({ foreignUrl: 'https://a.corp.local/mcp', mode: 'none' })?.mode).toBe(
      'none',
    );
  });

  it('warns about a shared service account and says nothing for the mode none (that has its own box)', () => {
    expect(modeWarning('service-account')).toContain('cannot tell the users apart');
    expect(modeWarning('none')).toBeNull();
    expect(modeWarning('')).toBeNull();
  });
});
