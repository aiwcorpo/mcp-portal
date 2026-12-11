import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { AdminService } from '../../api/generated';
import { etagOf } from '../../core/admin-etag';
import { HttpResponse, http } from 'msw';
import { SessionService } from '../../core/session.service';
import { seedForeignServer } from '../../../mocks/dynamic-mock';
import { useMockApi } from '../../../testing/mock-api';
import { Recorded, recordWrites } from '../../../testing/forms';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

describe('ForeignServerPage', () => {
  const { server, store } = useMockApi();
  const writes: Recorded[] = [];

  beforeAll(() => recordWrites(server, () => true, writes));
  beforeEach(() => {
    writes.length = 0;
    store.update({ admin: true });
  });

  async function open(serverId = 'mcp-wiki') {
    configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute(`/admin/servers/foreign/${serverId}`);
    await until(() => expect(text()).toContain('What the connector reports'));
    return harness;
  }

  it('shows the settings the gateway holds', async () => {
    seedForeignServer(store, 'wiki');
    await open();

    expect(text()).toContain('Foreign server Wiki');
    expect(text()).toContain('mcp-wiki');
    expect(text()).toContain('https://wiki.corp.local/mcp');
    expect(text()).toContain('User secret');
    expect(text()).toContain('Authorization: Bearer {credential}');
    expect(text()).toContain('All tools');
    expect(text()).not.toContain('Settings sent to the connector');
    expect(text()).toContain('The connection to this server waits for your approval');
  });

  it('shows the connector acknowledgement: status, certificate fields, catalog status and the skipped count', async () => {
    seedForeignServer(store, 'wiki');
    await open();

    expect(text()).toContain('The connector reached the server and completed the TLS handshake.');
    expect(text()).toMatch(/SHA-256 fingerprint\s*sha256:[0-9a-f]{64}/);
    expect(text()).toContain('CN=wiki.corp.local');
    expect(text()).toContain('CN=Corp Issuing CA 2');
    expect(text()).toContain('Names in the certificate');
    expect(text()).toContain('Valid until');
    expect(text()).toContain('Yes, the connector trusts the issuer');
    expect(text()).toContain('The tool list is ready.');
    expect(text()).toMatch(/Skipped tools 1/);
  });

  it('says a certificate that no authority issued can only be pinned', async () => {
    seedForeignServer(store, 'wiki', 'https://wiki.example-host.net/mcp');
    await open();

    expect(text()).toContain('No, it can only be pinned');
  });

  it('shows no certificate for plain HTTP, with a warning', async () => {
    seedForeignServer(store, 'wiki', 'http://wiki:8080/mcp');
    await open();

    expect(text()).toContain('Plain HTTP.');
    expect(text()).toContain('The connector reported no certificate.');
  });

  it('refreshes: asks the gateway to probe again and reads the report anew, without a second factor', async () => {
    store.update({ mfaFresh: false });
    seedForeignServer(store, 'wiki', 'https://wiki.slowcatalog.corp.local/mcp');
    await open();
    expect(text()).toContain('The connector is still reading the tools of the server.');
    expect(text()).toContain('Not built yet');

    button('Refresh').click();

    await until(() => expect(text()).toContain('The tool list is ready.'));
    expect(writes.map((write) => `${write.method} ${write.url}`)).toEqual([
      'POST /api/v1/admin/servers/mcp-wiki/refresh',
    ]);
  });

  it('shows a refresh that came too early as a refusal', async () => {
    seedForeignServer(store, 'wiki');
    await open();
    server.use(
      http.post(
        '/api/v1/admin/servers/mcp-wiki/refresh',
        () =>
          HttpResponse.json(
            { error: 'refresh_too_frequent', retryAfterSeconds: 5 },
            { status: 429, headers: { 'Retry-After': '5' } },
          ),
        { once: true },
      ),
    );

    button('Refresh').click();

    await until(() => expect(text()).toContain('The server was checked a moment ago.'));
  });

  it('warns about a server without authentication and says whether agents may call it', async () => {
    seedForeignServer(store, 'wiki', 'https://wiki.corp.local/mcp', {
      mode: 'none',
      noneAcknowledged: true,
      noneAgentsAllowed: true,
    });
    await open();

    expect(text()).toContain('No authentication.');
    expect(text()).toContain('Anyone who can reach its address on the network is served.');
    expect(text()).toContain('Agents may call this server.');
    expect(text()).not.toContain('Authorization:');
  });

  describe('enabling a disabled server', () => {
    async function openDisabled(): Promise<ReturnType<typeof configureTestApp>> {
      seedForeignServer(store, 'wiki');
      const navigation = configureTestApp();
      await TestBed.inject(SessionService).load();
      const api = TestBed.inject(AdminService);
      const response = await firstValueFrom(api.getAdminForeignServer('mcp-wiki', 'response'));
      await firstValueFrom(
        api.updateAdminForeignServer(etagOf(response)!, 'mcp-wiki', { enabled: false }),
      );
      writes.length = 0;
      await openRoute('/admin/servers/foreign/mcp-wiki');
      await until(() => expect(text()).toContain('Disabled'));
      return navigation;
    }

    it('offers Enable only while the server is disabled', async () => {
      seedForeignServer(store, 'wiki');
      await open();
      expect(text()).not.toContain('Disabled');
      expect(() => button('Enable')).toThrow();
    });

    it('sends only enabled: true with the tag of the server', async () => {
      store.update({ mfaFresh: true });
      await openDisabled();

      button('Enable').click();

      await until(() => expect(text()).toContain('Enabled the server mcp-wiki.'));
      const patch = writes.find((write) => write.method === 'PATCH');
      expect(patch?.url).toBe('/api/v1/admin/foreign-servers/mcp-wiki');
      expect(patch?.body).toEqual({ enabled: true });
      expect(patch?.headers['if-match']).toBeTruthy();
      await until(() => expect(() => button('Enable')).toThrow());
    });

    it('goes to the IdP for a fresh MFA when the gateway asks for it', async () => {
      store.update({ mfaFresh: false });
      const navigation = await openDisabled();

      button('Enable').click();

      await until(() =>
        expect(navigation.assign).toHaveBeenCalledWith(
          '/api/v1/auth/login?stepUp=true&returnPath=%2Fadmin%2Fservers%2Fforeign%2Fmcp-wiki%3Fmfa%3Dok',
        ),
      );
    });
  });

  it('shows a server that is not foreign as not found', async () => {
    configureTestApp();
    await TestBed.inject(SessionService).load();
    await openRoute('/admin/servers/foreign/mcp-jira');

    await until(() => expect(text()).toContain('Page not found.'));
    expect(text()).not.toContain('What the connector reports');
  });
});
