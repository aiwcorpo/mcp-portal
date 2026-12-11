import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import { ClassifyDialog, ClassifyDialogData } from './classify-dialog';
import { SessionService } from '../../core/session.service';
import { seedForeignServer } from '../../../mocks/dynamic-mock';
import { useMockApi } from '../../../testing/mock-api';
import { button, configureTestApp, openRoute, text, until } from '../../../testing/test-app';

/** A tool of a foreign server is classified by the administrator with any risk; the hint of the annotations is a floor. */
describe('AdminPage: tools of a foreign server', () => {
  const { server, store } = useMockApi();
  const bodies: Record<string, unknown>[] = [];

  beforeAll(() => {
    server.events.on('request:start', async ({ request }) => {
      if (request.method === 'POST' && request.url.includes('/approve')) {
        bodies.push((await request.clone().json()) as Record<string, unknown>);
      }
    });
  });
  beforeEach(() => {
    bodies.length = 0;
    store.update({ admin: true });
    seedForeignServer(store, 'wiki');
  });

  function dialog(): HTMLElement {
    const found = document.querySelector<HTMLElement>('mat-dialog-container');
    if (!found) {
      throw new Error('no dialog');
    }
    return found;
  }

  function choose(name: string, value: string): void {
    const input = dialog().querySelector<HTMLInputElement>(
      `input[name="${name}"][value="${value}"]`,
    );
    if (!input) {
      throw new Error(`no ${name}=${value}`);
    }
    input.click();
  }

  async function openDifferences(tool: string) {
    const navigation = configureTestApp();
    await TestBed.inject(SessionService).load();
    const harness = await openRoute('/admin');
    await until(() => expect(button(`Show differences (${tool})`)).toBeTruthy());
    button(`Show differences (${tool})`).click();
    await until(() => expect(button(`Classify and approve (${tool})`)).toBeTruthy());
    return { navigation, harness };
  }

  async function startClassification(tool: string) {
    const opened = await openDifferences(tool);
    button(`Classify and approve (${tool})`).click();
    await until(() => expect(dialog().querySelector('input[name="classify-risk"]')).toBeTruthy());
    return opened;
  }

  const confirmClassification = () => button('Approve with this classification', dialog());

  async function chooseAndConfirm(risk: string, action?: string): Promise<void> {
    choose('classify-risk', risk);
    if (action) {
      await until(() =>
        expect(
          dialog().querySelector(`input[name="classify-action"][value="${action}"]`),
        ).toBeTruthy(),
      );
      choose('classify-action', action);
    }
    await until(() =>
      expect(confirmClassification().getAttribute('aria-disabled')).not.toBe('true'),
    );
    confirmClassification().click();
  }

  it('lists the tools of a foreign server as waiting for a classification', async () => {
    configureTestApp();
    await TestBed.inject(SessionService).load();
    await openRoute('/admin');
    await until(() => expect(text()).toContain('mcp-wiki'));

    const row = Array.from(document.querySelectorAll('tr.tool')).find((tr) =>
      text(tr).includes('wiki__delete_page'),
    );
    expect(row && text(row)).toContain('Source: adapter');
    expect(row && text(row)).toContain('New · To classify');
  });

  it('shows the connection card of a foreign server with the system you chose and the address of the foreign server', async () => {
    configureTestApp();
    await TestBed.inject(SessionService).load();
    await openRoute('/admin');
    await until(() => expect(text()).toContain('Connection of Wiki'));

    const card = Array.from(document.querySelectorAll('section.card')).find((section) =>
      text(section).includes('Connection of Wiki'),
    );
    expect(card && text(card)).toContain('System chosen when adding the server');
    expect(card && text(card)).toContain('The certificate the foreign server presented.');
    expect(card && text(card)).not.toContain('System claimed by the server');
    expect(card && text(card)).toContain('https://wiki.corp.local/mcp');
    expect(card && text(card)).not.toContain('connector.platform.internal');
  });

  it('shows the hint on the definition as a hint, without the risk-lowering banner', async () => {
    await openDifferences('wiki__delete_page');

    expect(text()).toContain('Source: foreign server adapter.');
    expect(text()).toContain('Hint from the annotations and the name: Delete.');
    expect(text()).toContain('Only a hint.');
    expect(text()).not.toContain('Risk lowering.');
  });

  it('offers every risk with the actions that fit it, preselects nothing and names the hint', async () => {
    await startClassification('wiki__create_page');

    expect(
      Array.from(dialog().querySelectorAll<HTMLInputElement>('input[name="classify-risk"]')).map(
        (input) => input.value,
      ),
    ).toEqual(['READ_ONLY', 'UPDATE', 'DESTRUCTIVE']);
    expect(dialog().querySelectorAll('input[name="classify-risk"]:checked').length).toBe(0);
    expect(text(dialog())).toContain('Hint from the annotations and the name:');
    expect(text(dialog())).toContain('Write UPDATE');
    expect(text(dialog())).toContain('Approving needs confirmation of your identity (MFA)');
    expect(confirmClassification().getAttribute('aria-disabled')).toBe('true');

    choose('classify-risk', 'UPDATE');
    await until(() =>
      expect(
        Array.from(
          dialog().querySelectorAll<HTMLInputElement>('input[name="classify-action"]'),
        ).map((input) => input.value),
      ).toEqual(['update', 'admin']),
    );
    choose('classify-risk', 'DESTRUCTIVE');
    await until(() =>
      expect(
        Array.from(
          dialog().querySelectorAll<HTMLInputElement>('input[name="classify-action"]'),
        ).map((input) => input.value),
      ).toEqual(['delete', 'admin']),
    );
    expect(bodies).toEqual([]);
  });

  it('approves a tool at the level of its hint with the fresh MFA, without acceptRiskLowering', async () => {
    store.update({ mfaFresh: true });
    await startClassification('wiki__create_page');

    await chooseAndConfirm('UPDATE', 'update');

    await until(() => expect(text()).toContain('Approved the definition of wiki__create_page.'));
    expect(bodies).toEqual([
      { definitionHash: expect.stringMatching(/^sha256:/), risk: 'UPDATE', action: 'update' },
    ]);
    expect(store.state.classified['mcp-wiki/create_page']).toMatchObject({
      risk: 'UPDATE',
      action: 'update',
    });
  });

  it('approves above the hint without a lowering', async () => {
    store.update({ mfaFresh: true });
    await startClassification('wiki__search_pages');

    await chooseAndConfirm('UPDATE', 'update');

    await until(() => expect(text()).toContain('Approved the definition of wiki__search_pages.'));
    expect(bodies.at(-1)).not.toHaveProperty('acceptRiskLowering');
  });

  it('asks for the fresh MFA for a classification, a read included, and resumes after the return', async () => {
    const { navigation, harness } = await startClassification('wiki__search_pages');

    await chooseAndConfirm('READ_ONLY', 'read');

    await until(() => expect(navigation.assign).toHaveBeenCalled());
    expect(navigation.assign).toHaveBeenCalledWith(
      '/api/v1/auth/login?stepUp=true&returnPath=%2Fadmin%3Fmfa%3Dok',
    );
    expect(store.state.registryApproved).toEqual([]);

    store.update({ mfaFresh: true });
    await harness.navigateByUrl('/catalog');
    await harness.navigateByUrl('/admin?mfa=ok');

    await until(() => expect(text()).toContain('Approved the definition of wiki__search_pages.'));
    expect(store.state.classified['mcp-wiki/search_pages']).toMatchObject({ risk: 'READ_ONLY' });
  });

  it('treats a choice below the hint as a lowering: a warning, a confirmation, then acceptRiskLowering', async () => {
    store.update({ mfaFresh: true });
    await startClassification('wiki__delete_page');

    choose('classify-risk', 'READ_ONLY');
    await until(() => expect(text(dialog())).toContain('Below the hint.'));
    choose('classify-risk', 'DESTRUCTIVE');
    await until(() => expect(text(dialog())).not.toContain('Below the hint.'));
    choose('classify-risk', 'UPDATE');
    await until(() => expect(text(dialog())).toContain('Below the hint.'));
    await chooseAndConfirm('UPDATE', 'update');

    await until(() => expect(text(dialog())).toContain('Approve risk lowering?'));
    expect(bodies).toEqual([]);
    button('Approve risk lowering', dialog()).click();

    await until(() => expect(text()).toContain('Approved the definition of wiki__delete_page.'));
    expect(bodies).toEqual([
      {
        definitionHash: expect.stringMatching(/^sha256:/),
        acceptRiskLowering: true,
        risk: 'UPDATE',
        action: 'update',
      },
    ]);
  });

  it('sends nothing when the lowering is not confirmed', async () => {
    store.update({ mfaFresh: true });
    await startClassification('wiki__delete_page');
    await chooseAndConfirm('READ_ONLY', 'read');
    await until(() => expect(text(dialog())).toContain('Approve risk lowering?'));

    button('Cancel', dialog()).click();

    await until(() => expect(document.querySelector('mat-dialog-container')).toBeNull());
    expect(bodies).toEqual([]);
    expect(store.state.registryApproved).toEqual([]);
  });

  it('approves a destructive tool as destructive without any lowering', async () => {
    store.update({ mfaFresh: true });
    await startClassification('wiki__delete_page');

    await chooseAndConfirm('DESTRUCTIVE', 'delete');

    await until(() => expect(text()).toContain('Approved the definition of wiki__delete_page.'));
    expect(bodies).toEqual([
      { definitionHash: expect.stringMatching(/^sha256:/), risk: 'DESTRUCTIVE', action: 'delete' },
    ]);
  });
});

describe('ClassifyDialog of a foreign tool without a hint', () => {
  function open(data: Partial<ClassifyDialogData>) {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: MAT_DIALOG_DATA,
          useValue: {
            toolName: 'wiki__delete_page',
            hints: [],
            previous: null,
            riskHint: null,
            foreign: false,
            retry: null,
            ...data,
          },
        },
        { provide: MatDialogRef, useValue: { close: vi.fn() } },
      ],
    });
    const fixture = TestBed.createComponent(ClassifyDialog);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('offers every risk when the server is foreign, whatever the hint', () => {
    expect(open({ foreign: true }).querySelectorAll('input[name="classify-risk"]')).toHaveLength(3);
  });

  it('offers only READ_ONLY for an adapter server', () => {
    expect(open({ foreign: false }).querySelectorAll('input[name="classify-risk"]')).toHaveLength(
      1,
    );
  });
});
