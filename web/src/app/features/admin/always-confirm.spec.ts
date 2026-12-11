import { TestBed } from '@angular/core/testing';
import { HttpResponse, http } from 'msw';
import { SessionService } from '../../core/session.service';
import { useMockApi } from '../../../testing/mock-api';
import { Recorded, recordWrites } from '../../../testing/forms';
import {
  button,
  configureTestApp,
  labelled,
  openRoute,
  text,
  until,
} from '../../../testing/test-app';

const MARKS = '/api/v1/admin/registry/servers/mcp-confluence/tools/update_page/always-confirm';

describe('AdminPage: tools that always need a code', () => {
  const { server, store } = useMockApi();
  const writes: Recorded[] = [];

  beforeAll(() => recordWrites(server, (url) => url.endsWith('/always-confirm'), writes));
  beforeEach(() => {
    writes.length = 0;
    store.update({ admin: true, registryApproved: ['mcp-confluence/update_page'] });
  });

  async function open() {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute('/admin');
    await until(() => expect(text()).toContain('Tools that always need a code'));
    return { navigation, harness };
  }

  function toggle(tool: string): HTMLInputElement {
    const found = document.querySelector<HTMLInputElement>(
      `input[aria-label="Always require a code (${tool})"]`,
    );
    if (!found) {
      throw new Error(`no toggle for ${tool}`);
    }
    return found;
  }

  async function showTools(): Promise<void> {
    if (!text().includes('confluence__update_page')) {
      labelled('Show tools (Confluence)').click();
    }
    await until(() => expect(text()).toContain('confluence__update_page'));
  }

  it('offers the toggle only on approved tools that change something', async () => {
    await open();
    await showTools();

    expect(toggle('confluence__update_page')).toBeTruthy();
    expect(() => toggle('confluence__get_page')).toThrow();
  });

  it('sets the mark without a second factor and shows it as set', async () => {
    const { navigation } = await open();
    await showTools();

    toggle('confluence__update_page').click();

    await until(() => expect(text()).toContain('now always asks for a code.'));
    expect(writes.map((write) => write.method)).toEqual(['PUT']);
    expect(navigation.assign).not.toHaveBeenCalled();
    await until(() => expect(toggle('confluence__update_page').checked).toBe(true));
    await until(() =>
      expect(text(document.querySelector('.mark-list')!)).toContain('confluence__update_page'),
    );
  });

  it('lists a mark whose tool is gone and removes it after a fresh MFA', async () => {
    store.update({
      security: { ...store.state.security, marks: ['mcp-confluence/old_tool'] },
    });
    const { navigation, harness } = await open();
    expect(text(document.querySelector('.mark-list')!)).toContain('no longer in the registry');

    button(/^Remove \(confluence__old_tool\)/).click();
    await until(() => expect(navigation.assign).toHaveBeenCalledTimes(1));
    expect(store.state.security.marks).toEqual(['mcp-confluence/old_tool']);

    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');

    await until(() => expect(text()).toContain('The tool no longer always asks for a code.'));
    expect(store.state.security.marks).toEqual([]);
    expect(text()).toContain('No tool is marked.');
  });

  it('shows the existing mark of a tool and removes it from the row', async () => {
    store.update({
      mfaFresh: true,
      security: { ...store.state.security, marks: ['mcp-confluence/update_page'] },
    });
    await open();
    await showTools();
    expect(toggle('confluence__update_page').checked).toBe(true);

    toggle('confluence__update_page').click();

    await until(() => expect(text()).toContain('The tool no longer always asks for a code.'));
    expect(writes.map((write) => `${write.method} ${write.url}`)).toEqual([`DELETE ${MARKS}`]);
    await until(() => expect(toggle('confluence__update_page').checked).toBe(false));
  });

  it('puts the box back when setting the mark fails', async () => {
    server.use(
      http.put(MARKS, () => HttpResponse.json({ error: 'upstream_unavailable' }, { status: 503 })),
    );
    await open();
    await showTools();

    toggle('confluence__update_page').click();

    await until(() => expect(text()).toContain('The service is temporarily unavailable.'));
    await until(() => expect(toggle('confluence__update_page').checked).toBe(false));
  });

  it('puts the box back when removing the mark fails', async () => {
    store.update({
      mfaFresh: true,
      security: { ...store.state.security, marks: ['mcp-confluence/update_page'] },
    });
    server.use(
      http.delete(MARKS, () =>
        HttpResponse.json({ error: 'upstream_unavailable' }, { status: 503 }),
      ),
    );
    await open();
    await showTools();

    toggle('confluence__update_page').click();

    await until(() => expect(text()).toContain('The service is temporarily unavailable.'));
    await until(() => expect(toggle('confluence__update_page').checked).toBe(true));
  });

  it('drops a removal kept for a login that was abandoned when the page opens normally', async () => {
    store.update({
      security: { ...store.state.security, marks: ['mcp-confluence/old_tool'] },
    });
    const { navigation, harness } = await open();
    button(/^Remove \(confluence__old_tool\)/).click();
    await until(() => expect(navigation.assign).toHaveBeenCalledTimes(1));

    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin');
    await until(() => expect(text()).toContain('Tools that always need a code'));
    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');

    await until(() => expect(text()).toContain('Identity confirmed.'));
    expect(store.state.security.marks).toEqual(['mcp-confluence/old_tool']);
    expect(writes.filter((write) => write.method === 'DELETE')).toHaveLength(1);
  });
});
