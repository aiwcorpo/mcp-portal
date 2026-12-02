import { TestBed } from '@angular/core/testing';
import { DRAFT_MAX, RESUME_TTL_MS, ResumeIntentStore } from './resume-intent';

describe('ResumeIntentStore admin drafts', () => {
  let store: ResumeIntentStore;

  beforeEach(() => {
    sessionStorage.clear();
    store = TestBed.inject(ResumeIntentStore);
  });

  it('gives a draft of an administration page back once, to the user who saved it', () => {
    store.save(
      { kind: 'admin-draft', page: '/admin/servers', draft: '{"system":"notes"}' },
      'anna',
    );

    expect(store.take('admin-draft', 'jan')).toBeNull();
    store.save(
      { kind: 'admin-draft', page: '/admin/servers', draft: '{"system":"notes"}' },
      'anna',
    );
    expect(store.take('admin-draft', 'anna')?.draft).toBe('{"system":"notes"}');
    expect(store.take('admin-draft', 'anna')).toBeNull();
  });

  it('keeps a draft of a page two levels below the administration, and refuses a deeper or odd one', () => {
    const draft = '{"system":"wiki"}';
    store.save({ kind: 'admin-draft', page: '/admin/servers/foreign/new', draft }, 'anna');
    expect(store.take('admin-draft', 'anna')?.draft).toBe(draft);

    for (const page of ['/admin/a/b/c/d', '/admin/Servers', '/admin//x', '/admin/servers/../x']) {
      store.save({ kind: 'admin-draft', page, draft }, 'anna');
      expect(store.take('admin-draft', 'anna'), page).toBeNull();
    }
  });

  it('takes whatever is kept with takeAny, and drops what is old, foreign or malformed', () => {
    const now = Date.now();
    store.save({ kind: 'admin-draft', page: '/admin', draft: '{}' }, 'anna', now);
    expect(store.takeAny('anna', now)?.kind).toBe('admin-draft');

    store.save({ kind: 'admin-draft', page: '/admin', draft: '{}' }, 'anna', now);
    expect(store.takeAny('anna', now + RESUME_TTL_MS + 1)).toBeNull();

    store.save({ kind: 'admin-draft', page: '/api/v1/x', draft: '{}' }, 'anna', now);
    expect(store.takeAny('anna', now)).toBeNull();

    store.save(
      { kind: 'admin-draft', page: '/admin/servers', draft: 'x'.repeat(DRAFT_MAX + 1) },
      'anna',
      now,
    );
    expect(store.takeAny('anna', now)).toBeNull();
  });
});

describe('ResumeIntentStore approve-batch', () => {
  let store: ResumeIntentStore;
  const hash = 'sha256:' + 'a'.repeat(64);

  beforeEach(() => {
    sessionStorage.clear();
    store = TestBed.inject(ResumeIntentStore);
  });

  it('gives a confirmed batch back once, with the classification of each tool', () => {
    const intent = {
      kind: 'approve-batch' as const,
      serverId: 'mcp-gitlab',
      items: [
        {
          tool: 'list_projects',
          hash,
          classification: { risk: 'READ_ONLY' as const, action: 'read' as const },
        },
        { tool: 'create_issue', hash },
      ],
    };
    store.save(intent, 'anna');
    expect(store.take('approve-batch', 'jan')).toBeNull();
    store.save(intent, 'anna');
    expect(store.take('approve-batch', 'anna')).toEqual(intent);
    expect(store.take('approve-batch', 'anna')).toBeNull();
  });

  it('drops a batch that is empty, too long or has an odd tool, hash or classification', () => {
    const item = { tool: 'list_projects', hash };
    const odd = [
      { serverId: 'mcp-gitlab', items: [] },
      { serverId: 'mcp-gitlab', items: Array.from({ length: 501 }, () => item) },
      { serverId: 'mcp-gitlab', items: [{ ...item, tool: 'a b' }] },
      { serverId: 'mcp-gitlab', items: [{ ...item, hash: 'x y' }] },
      {
        serverId: 'mcp-gitlab',
        items: [{ ...item, classification: { risk: 'HIGH', action: 'read' } }],
      },
      { serverId: 'a b', items: [item] },
    ];
    for (const body of odd) {
      store.save({ kind: 'approve-batch', ...body } as never, 'anna');
      expect(store.take('approve-batch', 'anna')).toBeNull();
    }
  });

  it('discards only a batch, whoever saved it', () => {
    store.save(
      { kind: 'approve-batch', serverId: 'mcp-gitlab', items: [{ tool: 'a', hash }] },
      'anna',
    );
    store.discard('approve-batch');
    expect(store.take('approve-batch', 'anna')).toBeNull();

    store.save({ kind: 'enroll-authenticator' }, 'anna');
    store.discard('approve-batch');
    expect(store.take('enroll-authenticator', 'anna')).not.toBeNull();
  });
});
