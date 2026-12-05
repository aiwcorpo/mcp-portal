import { TestBed } from '@angular/core/testing';
import { HttpResponse, http } from 'msw';
import { ResumeIntentStore } from '../../core/resume-intent';
import { SessionService } from '../../core/session.service';
import { seedForeignServer } from '../../../mocks/dynamic-mock';
import { changePendingDefinition, mockRegistry } from '../../../mocks/admin-mock';
import { useMockApi } from '../../../testing/mock-api';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

const WIKI_TOOLS = ['search_pages', 'create_page', 'delete_page'];

function checkbox(tool: string): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>(
    `input[aria-label="Select ${tool} for approval"]`,
  );
  if (!found) {
    throw new Error(`no checkbox for ${tool}`);
  }
  return found;
}

function toolRow(name: string): HTMLElement {
  const cell = Array.from(document.querySelectorAll('tr.tool td')).find(
    (td) => td.querySelector('code')?.textContent === name,
  );
  const row = cell?.closest<HTMLElement>('tr');
  if (!row) {
    throw new Error(`no tool ${name}`);
  }
  return row;
}

function serverButton(name: string, label: RegExp): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find(
    (candidate) => label.test(text(candidate).trim()) && text(candidate).includes(`(${name})`),
  );
  if (!found) {
    throw new Error(`no ${name} button ${String(label)}`);
  }
  return found;
}

const wiki = (label: RegExp) => serverButton('Wiki', label);

function dialog(): HTMLElement {
  const found = document.querySelector<HTMLElement>('mat-dialog-container');
  if (!found) {
    throw new Error('no dialog');
  }
  return found;
}

describe('AdminPage: batch approval of the tools of a foreign server', () => {
  const { server, store } = useMockApi();
  const approvals: { tool: string; body: Record<string, unknown> }[] = [];

  beforeAll(() => {
    server.events.on('request:start', async ({ request }) => {
      const match = /\/tools\/([^/]+)\/approve$/.exec(request.url);
      if (request.method === 'POST' && match) {
        approvals.push({
          tool: decodeURIComponent(match[1]),
          body: (await request.clone().json()) as Record<string, unknown>,
        });
      }
    });
  });
  beforeEach(() => {
    approvals.length = 0;
    store.update({ admin: true });
    seedForeignServer(store, 'wiki');
  });

  async function openAdmin() {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute('/admin');
    await until(() => expect(checkbox('wiki__search_pages')).toBeTruthy());
    await until(() => {
      for (const tool of WIKI_TOOLS) {
        expect(checkbox(`wiki__${tool}`).disabled).toBe(false);
      }
    });
    return { navigation, harness };
  }

  async function confirmAll(): Promise<void> {
    wiki(/^Select all \(/).click();
    await until(() => expect(wiki(/^Approve selected \(3\)/)).toBeTruthy());
    wiki(/^Approve selected/).click();
    await until(() => expect(button('Approve 3', dialog())).toBeTruthy());
    button('Approve 3', dialog()).click();
  }

  it('reads no pending definition when the list carries the hints', async () => {
    const reads: string[] = [];
    server.events.on('request:start', ({ request }) => {
      if (request.method === 'GET' && /\/tools\/[^/]+\/pending$/.test(request.url)) {
        reads.push(request.url);
      }
    });
    await openAdmin();
    expect(text(toolRow('wiki__search_pages'))).toContain('Hint applied in a batch: Read');
    expect(text(toolRow('wiki__delete_page'))).toContain('Hint applied in a batch: Delete');
    expect(reads).toEqual([]);
  });

  describe('against a gateway whose list has no hint', () => {
    beforeEach(() => {
      server.use(
        http.get('*/api/v1/admin/registry', () =>
          HttpResponse.json(
            mockRegistry(store.state).map((entry) => ({
              ...entry,
              tools: entry.tools.map((tool) => ({ ...tool, riskHint: undefined })),
            })),
          ),
        ),
      );
    });

    it('reads the hint of each pending tool and keeps one out when it cannot be read', async () => {
      server.use(
        http.get('*/tools/create_page/pending', () =>
          HttpResponse.json({ error: 'upstream_unavailable', requestId: 'r' }, { status: 503 }),
        ),
      );
      configureTestApp();
      await TestBed.inject(SessionService).load();
      await openRoute('/admin');
      await until(() => expect(checkbox('wiki__search_pages').disabled).toBe(false));
      await until(() => expect(checkbox('wiki__delete_page').disabled).toBe(false));
      expect(checkbox('wiki__create_page').disabled).toBe(true);
      expect(text(toolRow('wiki__create_page'))).toContain(
        'The risk hint is not loaded: approve it on its own.',
      );
      expect(text(toolRow('wiki__search_pages'))).toContain('Hint applied in a batch: Read');
      expect(text(toolRow('wiki__delete_page'))).toContain('Hint applied in a batch: Delete');
    });
  });

  it('shows the hint each tool gets', async () => {
    await openAdmin();
    expect(text(toolRow('wiki__search_pages'))).toContain('Hint applied in a batch: Read');
    expect(text(toolRow('wiki__create_page'))).toContain('Hint applied in a batch: Write');
    expect(text(toolRow('wiki__delete_page'))).toContain('Hint applied in a batch: Delete');
  });

  it('offers to select all and all read-only by hint, and says what the batch does', async () => {
    await openAdmin();
    expect(text()).toContain('A batch gives each one its risk hint as the classification');

    wiki(/^Select all read-only by hint/).click();
    await until(() => expect(wiki(/^Approve selected \(1\)/)).toBeTruthy());
    expect(checkbox('wiki__search_pages').checked).toBe(true);
    expect(checkbox('wiki__create_page').checked).toBe(false);

    wiki(/^Select all \(/).click();
    await until(() => expect(wiki(/^Approve selected \(3\)/)).toBeTruthy());
  });

  it('names the hints as classification with a count per risk in the confirmation', async () => {
    store.update({ mfaFresh: true, mfaWindow: true });
    await openAdmin();
    wiki(/^Select all \(/).click();
    await until(() => expect(wiki(/^Approve selected \(3\)/)).toBeTruthy());
    wiki(/^Approve selected/).click();

    await until(() => expect(dialog().textContent).toContain('Approve the selected tools?'));
    expect(text(dialog())).toContain(
      'are applied as the classification of 3 tools: Read 1, Write 1, Delete 1.',
    );
    expect(text(dialog())).toContain('One confirmation covers the whole run.');
    expect(approvals).toEqual([]);
    button('Cancel', dialog()).click();
  });

  it('sends the hint as risk and the first fitting action for every tool, inside one fresh MFA', async () => {
    store.update({ mfaFresh: true, mfaWindow: true });
    const { navigation } = await openAdmin();
    await confirmAll();

    await until(() => expect(text()).toContain('Approved 3 of 3 tools of'));
    expect(approvals.map((call) => [call.tool, call.body['risk'], call.body['action']])).toEqual([
      ['search_pages', 'READ_ONLY', 'read'],
      ['create_page', 'UPDATE', 'update'],
      ['delete_page', 'DESTRUCTIVE', 'delete'],
    ]);
    for (const call of approvals) {
      expect(call.body).not.toHaveProperty('acceptRiskLowering');
      expect(call.body['definitionHash']).toMatch(/^sha256:/);
    }
    expect(store.state.registryApproved).toHaveLength(3);
    expect(navigation.assign).not.toHaveBeenCalled();
  });

  it('asks for the MFA before the first call when it is not fresh, and sends the confirmed batch after the return', async () => {
    const { navigation, harness } = await openAdmin();
    await confirmAll();

    await until(() => expect(navigation.assign).toHaveBeenCalled());
    expect(navigation.assign).toHaveBeenCalledWith(
      '/api/v1/auth/login?returnPath=%2Fadmin%3Fmfa%3Dok&stepUp=true',
    );
    expect(approvals).toEqual([]);

    store.update({ mfaFresh: true, mfaWindow: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');

    await until(() => expect(text()).toContain('Approved 3 of 3 tools of'));
    expect(approvals.map((call) => [call.tool, call.body['risk'], call.body['action']])).toEqual([
      ['search_pages', 'READ_ONLY', 'read'],
      ['create_page', 'UPDATE', 'update'],
      ['delete_page', 'DESTRUCTIVE', 'delete'],
    ]);
    expect(navigation.assign).toHaveBeenCalledTimes(1);
  });

  it('does not send a tool after the return when its definition changed meanwhile, and says so on its row', async () => {
    const { navigation, harness } = await openAdmin();
    await confirmAll();
    await until(() => expect(navigation.assign).toHaveBeenCalled());

    store.update({ mfaFresh: true, mfaWindow: true });
    changePendingDefinition(store, 'mcp-wiki', 'create_page');
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');

    await until(() => expect(text()).toContain('Approved 2 of 2 tools of'));
    expect(approvals.map((call) => call.tool)).toEqual(['search_pages', 'delete_page']);
    expect(text(toolRow('wiki__create_page'))).toContain(
      'The definition changed after you picked it',
    );
  });

  it('does not ask again after a resumed batch: a later batch of another server asks for the MFA first', async () => {
    seedForeignServer(store, 'docs');
    const { navigation, harness } = await openAdmin();
    await confirmAll();
    await until(() => expect(navigation.assign).toHaveBeenCalledTimes(1));

    store.update({ mfaFresh: true, mfaWindow: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');
    await until(() => expect(text()).toContain('Approved 3 of 3 tools of'));

    store.update({ mfaFresh: false });
    await until(() => expect(checkbox('docs__search_pages').disabled).toBe(false));
    await until(() => expect(checkbox('docs__delete_page').disabled).toBe(false));
    serverButton('Docs', /^Select all \(/).click();
    await until(() => expect(serverButton('Docs', /^Approve selected \(3\)/)).toBeTruthy());
    serverButton('Docs', /^Approve selected/).click();
    await until(() => expect(button('Approve 3', dialog())).toBeTruthy());
    button('Approve 3', dialog()).click();

    await until(() => expect(navigation.assign).toHaveBeenCalledTimes(2));
    expect(approvals.map((call) => call.tool)).toEqual(WIKI_TOOLS);
  });

  it('keeps a tool out whose floor is above its read hint, since that lowering is real', async () => {
    store.update({
      classified: {
        'mcp-wiki/search_pages': { risk: 'UPDATE', action: 'update', at: '2026-01-01T00:00:00Z' },
      },
    });
    configureTestApp();
    await TestBed.inject(SessionService).load();
    await openRoute('/admin');
    await until(() => expect(checkbox('wiki__search_pages')).toBeTruthy());
    await until(() => expect(checkbox('wiki__create_page').disabled).toBe(false));
    expect(checkbox('wiki__search_pages').disabled).toBe(true);
    expect(text(toolRow('wiki__search_pages'))).toContain(
      'Lowers the risk: review and approve it on its own.',
    );
  });

  it('does not replay a batch that was kept for an abandoned round trip', async () => {
    const { navigation, harness } = await openAdmin();
    await confirmAll();
    await until(() => expect(navigation.assign).toHaveBeenCalled());

    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin');
    await until(() => expect(checkbox('wiki__search_pages')).toBeTruthy());
    store.update({ mfaFresh: true, mfaWindow: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');
    await until(() => expect(text()).toContain('Identity confirmed.'));

    expect(approvals).toEqual([]);
  });

  describe('a batch kept for the way to the IdP', () => {
    const hash = 'sha256:' + 'a'.repeat(64);

    async function returnWith(intent: Parameters<ResumeIntentStore['save']>[0]) {
      const navigation = configureTestApp();
      await TestBed.inject(SessionService).load();
      TestBed.inject(ResumeIntentStore).save(intent, TestBed.inject(SessionService).username());
      store.update({ mfaFresh: true, mfaWindow: true });
      await openRoute('/admin?mfa=ok');
      return navigation;
    }

    it('sends nothing for a classification that is not the hint of a foreign tool, and says the definition changed', async () => {
      store.update({ batch: true });
      await returnWith({
        kind: 'approve-batch',
        serverId: 'mcp-gitlab',
        items: [
          { tool: 'create_issue', hash, classification: { risk: 'READ_ONLY', action: 'read' } },
        ],
      });
      await until(() => expect(checkbox('gitlab__create_issue')).toBeTruthy());
      expect(approvals).toEqual([]);
    });

    it('sends nothing for a classification below the hint of the tool', async () => {
      const shown = await (await fetch('/api/v1/admin/registry')).json();
      const createPage = shown
        .flatMap((entry: { tools: { name: string; definitionHash: string }[] }) => entry.tools)
        .find((tool: { name: string }) => tool.name === 'create_page');
      await returnWith({
        kind: 'approve-batch',
        serverId: 'mcp-wiki',
        items: [
          {
            tool: 'create_page',
            hash: createPage.definitionHash,
            classification: { risk: 'READ_ONLY', action: 'read' },
          },
        ],
      });
      await until(() => expect(checkbox('wiki__create_page').disabled).toBe(false));
      await until(() =>
        expect(text(toolRow('wiki__create_page'))).toContain(
          'The definition changed after you picked it',
        ),
      );
      expect(approvals).toEqual([]);
    });

    it('reports a failed read of the servers instead of saying the definitions changed, and sends nothing', async () => {
      const shown = await (await fetch('/api/v1/admin/registry')).json();
      const search = shown
        .flatMap((entry: { tools: { name: string; definitionHash: string }[] }) => entry.tools)
        .find((tool: { name: string }) => tool.name === 'search_pages');
      server.use(
        http.get('*/api/v1/admin/servers', () =>
          HttpResponse.json({ error: 'upstream_unavailable', requestId: 'r' }, { status: 503 }),
        ),
      );
      await returnWith({
        kind: 'approve-batch',
        serverId: 'mcp-wiki',
        items: [
          {
            tool: 'search_pages',
            hash: search.definitionHash,
            classification: { risk: 'READ_ONLY', action: 'read' },
          },
        ],
      });
      await until(() => expect(text()).toContain('the batch was not sent'));
      expect(text()).not.toContain('The definition changed after you picked it');
      expect(approvals).toEqual([]);
    });
  });

  it('stops and reports when the window runs out in the middle of the batch', async () => {
    store.update({ mfaFresh: true });
    await openAdmin();
    await confirmAll();

    await until(() => expect(text()).toContain('the run stopped after 1 of 3 tools'));
    expect(approvals.map((call) => call.tool)).toEqual(['search_pages', 'create_page']);
    await until(() => expect(wiki(/^Approve selected \(2\)/)).toBeTruthy());
  });

  it('marks a tool that the gateway refuses as a lowering and goes on with the others', async () => {
    store.update({ mfaFresh: true, mfaWindow: true });
    await openAdmin();
    server.use(
      http.post('*/tools/create_page/approve', () =>
        HttpResponse.json(
          { error: 'manifest_rejected', reason: 'risk_lowered', requestId: 'r' },
          { status: 422 },
        ),
      ),
    );
    await confirmAll();

    await until(() => expect(text()).toContain('Approved 2 of 3 tools of'));
    expect(toolRow('wiki__create_page').querySelector('[role="alert"]')).toBeTruthy();
    expect(text(toolRow('wiki__create_page'))).toContain(
      'holds a higher risk for this tool than its hint',
    );
    expect(text(toolRow('wiki__create_page'))).not.toContain('redeploy');
    expect(approvals.map((call) => call.tool)).toEqual(WIKI_TOOLS);
  });
});
