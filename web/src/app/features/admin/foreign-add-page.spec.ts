import { TestBed } from '@angular/core/testing';
import { SessionService } from '../../core/session.service';
import { useMockApi } from '../../../testing/mock-api';
import { Recorded, field, fill, recordWrites, tick } from '../../../testing/forms';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

describe('ForeignAddPage', () => {
  const { server, store } = useMockApi();
  const writes: Recorded[] = [];
  const PAGE = '/admin/servers/foreign/new';

  beforeAll(() =>
    recordWrites(server, (url) => url.startsWith('/api/v1/admin/foreign-servers'), writes),
  );
  beforeEach(() => {
    writes.length = 0;
    store.update({ admin: true });
  });

  async function open(url = PAGE) {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute(url);
    await until(() => expect(document.getElementById('fs-url')).toBeTruthy());
    return { navigation, harness };
  }

  function chooseMode(mode: string): void {
    const input = document.querySelector<HTMLInputElement>(
      `input[name="auth-mode"][value="${mode}"]`,
    );
    if (!input) {
      throw new Error(`no mode ${mode}`);
    }
    input.click();
  }

  async function fillBasics(system = 'wiki', url = 'https://wiki.corp.local/mcp'): Promise<void> {
    fill('fs-system', system);
    fill('fs-url', url);
    chooseMode('user-secret');
    await until(() => expect(document.getElementById('fs-header')).toBeTruthy());
  }

  const submit = () => button('Add server', document.querySelector('form')!);

  it('opens with nothing chosen for the authentication and lists every mode the gateway knows', async () => {
    await open();

    const modes = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="auth-mode"]'),
    );
    expect(modes.map((input) => input.value)).toEqual([
      'user-secret',
      'service-account',
      'token-exchange',
      'none',
    ]);
    expect(modes.some((input) => input.checked)).toBe(false);
    expect(document.getElementById('fs-header')).toBeNull();
    expect(text()).toContain('Add foreign server');
  });

  it('explains the TLS check, and says so when the address is plain HTTP', async () => {
    await open();
    expect(text()).toContain('You will see the server certificate after adding it');
    expect(text()).toContain('approve it with the connection');

    fill('fs-url', 'http://wiki:8080/mcp');
    await until(() =>
      expect(text()).toContain('This address uses plain HTTP: there is no certificate'),
    );
  });

  it('shows the warning and asks for the acknowledgement when no authentication is chosen', async () => {
    await open();
    fill('fs-system', 'wiki');
    fill('fs-url', 'https://wiki.corp.local/mcp');

    chooseMode('none');

    await until(() =>
      expect(text()).toContain('The server serves anyone who can reach its address'),
    );
    expect(document.getElementById('fs-header')).toBeNull();
    submit().click();
    await until(() => expect(text()).toContain('Tick the box to confirm.'));
    expect(writes).toEqual([]);
    expect(document.getElementById('fs-ack')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('sends the mode none with the acknowledgement and without a header', async () => {
    store.update({ mfaFresh: true });
    await open();
    fill('fs-system', 'wiki');
    fill('fs-url', 'https://wiki.corp.local/mcp');
    chooseMode('none');
    await until(() => expect(document.getElementById('fs-ack')).toBeTruthy());
    (field('fs-ack') as HTMLInputElement).click();
    tick('noneAgentsAllowed').click();

    submit().click();

    await until(() => expect(text()).toContain('Added the foreign server mcp-wiki.'));
    expect(writes).toEqual([
      {
        method: 'POST',
        url: '/api/v1/admin/foreign-servers',
        headers: {},
        body: {
          system: 'wiki',
          foreignUrl: 'https://wiki.corp.local/mcp',
          auth: { mode: 'none', noneAcknowledged: true, noneAgentsAllowed: true },
        },
      },
    ]);
  });

  it('forgets an acknowledgement when another mode is chosen in between', async () => {
    const { harness } = await open();
    chooseMode('none');
    await until(() => expect(document.getElementById('fs-ack')).toBeTruthy());
    (field('fs-ack') as HTMLInputElement).click();
    harness.fixture.detectChanges();
    chooseMode('service-account');
    harness.fixture.detectChanges();
    chooseMode('none');
    await until(() => expect(document.getElementById('fs-ack')).toBeTruthy());

    expect((field('fs-ack') as HTMLInputElement).checked).toBe(false);
  });

  it('warns that one service account serves everyone', async () => {
    await open();
    chooseMode('service-account');

    await until(() => expect(text()).toContain('cannot tell users apart'));
    expect((field('fs-header') as HTMLInputElement).value).toBe('Authorization');
    expect((field('fs-template') as HTMLInputElement).value).toBe('Bearer {credential}');
  });

  it('warns when a credential would go over plain HTTP', async () => {
    await open();
    await fillBasics('wiki', 'http://wiki:8080/mcp');
    expect(text()).not.toContain('travels in clear text');

    (field('fs-plain') as HTMLInputElement).click();

    await until(() =>
      expect(text()).toContain('the credential in the header travels in clear text'),
    );
  });

  it('shows what is wrong next to the field and sends nothing', async () => {
    await open();
    fill('fs-system', 'Wiki');
    fill('fs-url', 'https://wiki.corp.local/mcp?token=1');
    chooseMode('user-secret');
    await until(() => expect(document.getElementById('fs-header')).toBeTruthy());
    fill('fs-header', 'Cookie');
    fill('fs-template', 'Bearer');

    submit().click();

    await until(() => expect(text()).toContain('Enter a system identifier'));
    expect(text()).toContain('no query and no fragment');
    expect(text()).toContain('Use Authorization, Api-Key, Private-Token');
    expect(text()).toContain('The template needs exactly one {credential}');
    expect(writes).toEqual([]);
  });

  it('adds the server, sends the tool selection and shows the report of the connector', async () => {
    store.update({ mfaFresh: true });
    await open();
    await fillBasics();
    (document.querySelectorAll('input[name="tools-selection"]')[1] as HTMLInputElement).click();
    await until(() => expect(document.getElementById('fs-include')).toBeTruthy());
    fill('fs-include', 'wiki_search\nwiki_get');
    fill('fs-prefix', 'wiki_');

    submit().click();

    await until(() => expect(text()).toContain('Added the foreign server mcp-wiki.'));
    expect(writes).toEqual([
      {
        method: 'POST',
        url: '/api/v1/admin/foreign-servers',
        headers: {},
        body: {
          system: 'wiki',
          foreignUrl: 'https://wiki.corp.local/mcp',
          auth: {
            mode: 'user-secret',
            header: { name: 'Authorization', template: 'Bearer {credential}' },
          },
          tools: { include: ['wiki_search', 'wiki_get'], stripPrefix: 'wiki_' },
        },
      },
    ]);
    await until(() => expect(text()).toContain('What the connector reports'));
    expect(text()).toContain('wiki_search, wiki_get');
    expect(text()).toContain('CN=wiki.corp.local');
    expect(text()).toContain('The tool list is ready.');
    expect(text()).toContain('The connection to this server waits for your approval');
  });

  describe('the fresh MFA', () => {
    it('keeps the form, goes to the IdP and gives the form back after the return', async () => {
      const { navigation, harness } = await open();
      await fillBasics();

      submit().click();

      await until(() =>
        expect(navigation.assign).toHaveBeenCalledWith(
          '/api/v1/auth/login?stepUp=true&returnPath=%2Fadmin%2Fservers%2Fforeign%2Fnew%3Fmfa%3Dok',
        ),
      );
      const kept = JSON.parse(sessionStorage.getItem('mcp-portal-resume')!).intent;
      expect(kept.page).toBe(PAGE);
      expect(JSON.parse(kept.draft)).toMatchObject({ system: 'wiki', mode: 'user-secret' });

      store.update({ mfaFresh: true });
      await harness.navigateByUrl('/catalog');
      await harness.navigateByUrl(`${PAGE}?mfa=ok`);
      await until(() =>
        expect(text()).toContain('Identity confirmed. Check the form and add the server again.'),
      );
      expect(field('fs-url').value).toBe('https://wiki.corp.local/mcp');
      expect(
        document.querySelector<HTMLInputElement>('input[name="auth-mode"][value="user-secret"]')
          ?.checked,
      ).toBe(true);

      submit().click();
      await until(() => expect(text()).toContain('Added the foreign server mcp-wiki.'));
    });

    it('shows an error instead of going round again when the return was no MFA', async () => {
      const { navigation, harness } = await open();
      await fillBasics();
      submit().click();
      await until(() => expect(navigation.assign).toHaveBeenCalledTimes(1));

      await harness.navigateByUrl('/catalog');
      await harness.navigateByUrl(`${PAGE}?mfa=ok`);
      await until(() => expect(field('fs-url').value).toBe('https://wiki.corp.local/mcp'));
      submit().click();

      await until(() => expect(text()).toContain('requires re-authentication'));
      expect(navigation.assign).toHaveBeenCalledTimes(1);
    });
  });

  describe('refusals in plain words', () => {
    beforeEach(() => store.update({ mfaFresh: true }));

    it.each([
      [
        'wiki',
        'https://wiki.unreachable.corp.local/mcp',
        'could not connect to the foreign server',
      ],
      ['wiki', 'https://wiki.notls.corp.local/mcp', 'could not complete a TLS handshake'],
      ['wiki', 'https://wiki.refused.corp.local/mcp', 'refuses to connect to this address'],
      ['wiki', 'https://wiki.badconfig.corp.local/mcp', 'concurrent calls times response size'],
      ['wiki', 'https://127.0.0.1/mcp', 'resolves to a loopback'],
      ['jira', 'https://jira.corp.local/mcp', 'already exists'],
      ['newsystem', 'https://wiki.corp.local/mcp', 'has no such authentication mode'],
    ])('explains the refusal of %s at %s', async (system, url, words) => {
      await open();
      fill('fs-system', system);
      fill('fs-url', url);
      chooseMode('user-secret');
      await until(() => expect(document.getElementById('fs-header')).toBeTruthy());

      submit().click();

      await until(() => expect(text()).toContain(words));
      expect(document.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0);
      expect(store.state.mfaFresh).toBe(true);
      expect(store.state.foreignServers).toEqual([]);
    });
  });
});
