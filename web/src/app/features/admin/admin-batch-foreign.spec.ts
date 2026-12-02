import { TestBed } from '@angular/core/testing';
import { HttpResponse, http } from 'msw';
import { SessionService } from '../../core/session.service';
import { seedForeignServer } from '../../../mocks/dynamic-mock';
import { changePendingDefinition } from '../../../mocks/admin-mock';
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

function wiki(label: RegExp): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll('button')).find(
    (candidate) => label.test(text(candidate).trim()) && text(candidate).includes('(Wiki)'),
  );
  if (!found) {
    throw new Error(`no Wiki button ${String(label)}`);
  }
  return found;
}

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

  it('keeps a tool out when its hint cannot be read, with the reason, and shows the hint of the others', async () => {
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

  it('does not ask again right after a return, so a login without MFA ends in the stop of the run', async () => {
    const { navigation, harness } = await openAdmin();
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');
    await until(() => expect(checkbox('wiki__search_pages').disabled).toBe(false));
    await until(() => expect(checkbox('wiki__delete_page').disabled).toBe(false));
    await confirmAll();

    await until(() => expect(text()).toContain('the run stopped after 0 of 3 tools'));
    expect(approvals.map((call) => call.tool)).toEqual(['search_pages']);
    expect(navigation.assign).not.toHaveBeenCalled();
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
    expect(approvals.map((call) => call.tool)).toEqual(WIKI_TOOLS);
  });
});
