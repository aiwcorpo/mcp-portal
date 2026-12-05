import { http, HttpResponse, type HttpHandler } from 'msw';
import type {
  AlwaysConfirmList,
  ConfirmationLevel,
  ConfirmationLevelView,
  SecuritySettings,
  SecuritySettingsBounds,
  SecuritySettingsView,
} from '../app/api/generated';
import type { AdminState } from './admin-mock';
import { mockRegistry } from './admin-mock';
import type { MockContext } from './m3-mock';
import type { MockStore } from './portal-mock';

/** Mock layer for the security settings, the marks of tools that always need a code and the level of the user. */

export interface SecurityMockState {
  settings: SecuritySettings;
  /** What the operator and the profile allow; a test narrows it to see the locked controls. */
  bounds: SecuritySettingsBounds;
  /** The document changed behind the page's back this many times: the etag moves with it. */
  revision: number;
  /** `<serverId>/<tool>` of the marked tools, including ones that left the registry. */
  marks: string[];
  /** The level the signed-in user chose, or null. */
  userLevel: ConfirmationLevel | null;
}

export function initialSecurity(): SecurityMockState {
  return {
    settings: {
      adminMfaMaxAge: 300,
      confirmationFloor: 'destructive',
      confirmationDefault: 'destructive',
      confirmationUserChoice: true,
      requireMfaForAllApprovals: false,
      autoAcceptDescriptionChanges: false,
    },
    bounds: {
      adminMfaMaxAge: { min: 300, max: 900 },
      confirmationFloorMinimum: 'destructive',
      confirmationUserChoiceAllowed: true,
      autoAcceptDescriptionChangesAllowed: true,
    },
    revision: 1,
    marks: [],
    userLevel: null,
  };
}

const ORDER: Record<ConfirmationLevel, number> = { none: 0, destructive: 1, writes: 2 };
const higher = (a: ConfirmationLevel, b: ConfirmationLevel): ConfirmationLevel =>
  ORDER[a] >= ORDER[b] ? a : b;

/** The level of a call: the floor, the choice of the user or the default; without a choice only a raise stays. */
export function effectiveLevel(security: SecurityMockState): ConfirmationLevel {
  const { confirmationFloor, confirmationDefault, confirmationUserChoice } = security.settings;
  const chosen = security.userLevel;
  if (confirmationUserChoice) {
    return higher(confirmationFloor, chosen ?? confirmationDefault);
  }
  return higher(
    confirmationFloor,
    chosen === null ? confirmationDefault : higher(confirmationDefault, chosen),
  );
}

const etagOf = (revision: number): string => `"settings-${revision}"`;

function loosens(before: SecuritySettings, after: SecuritySettings): boolean {
  return (
    after.adminMfaMaxAge > before.adminMfaMaxAge ||
    ORDER[after.confirmationFloor] < ORDER[before.confirmationFloor] ||
    ORDER[after.confirmationDefault] < ORDER[before.confirmationDefault] ||
    (after.confirmationUserChoice && !before.confirmationUserChoice) ||
    (after.autoAcceptDescriptionChanges && !before.autoAcceptDescriptionChanges) ||
    (!after.requireMfaForAllApprovals && before.requireMfaForAllApprovals)
  );
}

export function createSettingsHandlers(store: MockStore, ctx: MockContext): HttpHandler[] {
  const { at } = ctx;
  const state = (): AdminState => store.state;
  const security = (): SecurityMockState => state().security;
  const headers = { 'X-Request-Id': ctx.requestId };
  const refused = (): Response | undefined =>
    ctx.unauthenticated() ?? (state().admin ? undefined : ctx.failure('access_denied', 403));
  const stepUp = (page: string): Response =>
    HttpResponse.json(
      {
        error: 'step_up_required',
        stepUpUrl: `/api/v1/auth/login?stepUp=true&returnPath=${page}`,
        requestId: ctx.requestId,
      },
      { status: 401, headers },
    );
  const usedFreshMfa = (): void => {
    if (!state().mfaWindow) {
      store.update({ mfaFresh: false });
    }
  };
  const setSecurity = (change: Partial<SecurityMockState>): void =>
    store.update({ security: { ...security(), ...change } });

  const view = (): SecuritySettingsView => ({ ...security().settings, bounds: security().bounds });

  const rejection = (next: SecuritySettings): Response | undefined => {
    const { bounds } = security();
    const window = bounds.adminMfaMaxAge;
    if (next.adminMfaMaxAge < window.min || next.adminMfaMaxAge > window.max) {
      return ctx.failure('admin_mfa_max_age_out_of_range', 422, {
        min: window.min,
        max: window.max,
      });
    }
    if (ORDER[next.confirmationFloor] < ORDER[bounds.confirmationFloorMinimum]) {
      return ctx.failure('confirmation_floor_below_minimum', 422, {
        minimum: bounds.confirmationFloorMinimum,
      });
    }
    if (ORDER[next.confirmationDefault] < ORDER[next.confirmationFloor]) {
      return ctx.failure('confirmation_default_below_floor', 422);
    }
    if (next.confirmationUserChoice && !bounds.confirmationUserChoiceAllowed) {
      return ctx.failure('confirmation_user_choice_not_allowed', 422);
    }
    if (next.autoAcceptDescriptionChanges && !bounds.autoAcceptDescriptionChangesAllowed) {
      return ctx.failure('auto_accept_not_allowed', 422);
    }
    return undefined;
  };

  const registered = (): { key: string; risk: string | undefined }[] =>
    mockRegistry(state()).flatMap((server) =>
      server.tools
        .filter((tool) => tool.status === 'approved')
        .map((tool) => ({ key: `${server.serverId}/${tool.name}`, risk: tool.risk })),
    );
  const known = (): Set<string> =>
    new Set(
      mockRegistry(state()).flatMap((server) =>
        server.tools.map((tool) => `${server.serverId}/${tool.name}`),
      ),
    );

  const levelView = (): ConfirmationLevelView => ({
    floor: security().settings.confirmationFloor,
    default: security().settings.confirmationDefault,
    userChoice: security().settings.confirmationUserChoice,
    userLevel: security().userLevel,
    effectiveLevel: effectiveLevel(security()),
  });

  return [
    http.get(at('/api/v1/admin/settings/security'), () => {
      const denied = refused();
      if (denied) {
        return denied;
      }
      return store.state.scenario === 'errors'
        ? ctx.failure('upstream_unavailable', 503)
        : HttpResponse.json(view(), { headers: { ...headers, ETag: etagOf(security().revision) } });
    }),
    http.put(at('/api/v1/admin/settings/security'), async ({ request, cookies }) => {
      if (!ctx.csrfValid(request, cookies)) {
        return undefined;
      }
      const denied = refused();
      if (denied) {
        return denied;
      }
      const ifMatch = request.headers.get('If-Match');
      if (ifMatch === null) {
        return ctx.failure('precondition_required', 428);
      }
      const next = (await request.json().catch(() => null)) as SecuritySettings | null;
      if (next === null || typeof next !== 'object') {
        return ctx.failure('invalid_request', 400);
      }
      if (ifMatch !== etagOf(security().revision)) {
        return ctx.failure('precondition_failed', 412);
      }
      const invalid = rejection(next);
      if (invalid) {
        return invalid;
      }
      const before = security().settings;
      const changed = JSON.stringify(before) !== JSON.stringify(next);
      if (changed && loosens(before, next)) {
        if (!store.state.mfaFresh) {
          return stepUp('/admin/security');
        }
        usedFreshMfa();
      }
      if (changed) {
        setSecurity({ settings: { ...next }, revision: security().revision + 1 });
      }
      return HttpResponse.json(view(), {
        headers: { ...headers, ETag: etagOf(security().revision) },
      });
    }),
    http.get(at('/api/v1/admin/always-confirm'), () => {
      const denied = refused();
      if (denied) {
        return denied;
      }
      const present = known();
      const list: AlwaysConfirmList = {
        marks: [...security().marks].sort().map((key) => {
          const [serverId, tool] = key.split('/') as [string, string];
          return {
            serverId: serverId as AlwaysConfirmList['marks'][number]['serverId'],
            tool,
            ...(present.has(key) ? {} : { registered: false as const }),
          };
        }),
      };
      return HttpResponse.json(list, { headers });
    }),
    http.put(
      at('/api/v1/admin/registry/servers/:serverId/tools/:tool/always-confirm'),
      ({ request, cookies, params }) => {
        if (!ctx.csrfValid(request, cookies)) {
          return undefined;
        }
        const denied = refused();
        if (denied) {
          return denied;
        }
        const key = `${String(params['serverId'])}/${String(params['tool'])}`;
        if (!known().has(key)) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const approved = registered().find((entry) => entry.key === key);
        if (!approved) {
          return ctx.failure('tool_not_approved', 422);
        }
        if (approved.risk === 'READ_ONLY') {
          return ctx.failure('always_confirm_not_applicable', 422);
        }
        if (!security().marks.includes(key)) {
          setSecurity({ marks: [...security().marks, key] });
        }
        return new HttpResponse(null, { status: 204, headers });
      },
    ),
    http.delete(
      at('/api/v1/admin/registry/servers/:serverId/tools/:tool/always-confirm'),
      ({ request, cookies, params }) => {
        if (!ctx.csrfValid(request, cookies)) {
          return undefined;
        }
        const denied = refused();
        if (denied) {
          return denied;
        }
        if (!store.state.mfaFresh) {
          return stepUp('/admin/registry');
        }
        const key = `${String(params['serverId'])}/${String(params['tool'])}`;
        if (!security().marks.includes(key) && !known().has(key)) {
          return ctx.failure('not_found_or_denied', 404);
        }
        usedFreshMfa();
        setSecurity({ marks: security().marks.filter((mark) => mark !== key) });
        return new HttpResponse(null, { status: 204, headers });
      },
    ),
    http.get(at('/api/v1/me/confirmation-level'), () => {
      const gone = ctx.unauthenticated();
      if (gone) {
        return gone;
      }
      return store.state.scenario === 'errors'
        ? ctx.failure('upstream_unavailable', 503)
        : HttpResponse.json(levelView(), { headers });
    }),
    http.put(at('/api/v1/me/confirmation-level'), async ({ request, cookies }) => {
      if (!ctx.csrfValid(request, cookies)) {
        return undefined;
      }
      const gone = ctx.unauthenticated();
      if (gone) {
        return gone;
      }
      const body = (await request.json().catch(() => null)) as { level?: unknown } | null;
      const level = body?.level;
      if (level !== null && !(typeof level === 'string' && level in ORDER)) {
        return ctx.failure('invalid_request', 400);
      }
      if (!security().settings.confirmationUserChoice) {
        return ctx.failure('confirmation_level_fixed', 409);
      }
      const next = level as ConfirmationLevel | null;
      const lowering =
        next === null
          ? ORDER[security().settings.confirmationDefault] < ORDER[effectiveLevel(security())]
          : ORDER[next] < ORDER[effectiveLevel(security())];
      if (next !== null && ORDER[next] < ORDER[security().settings.confirmationFloor]) {
        return ctx.failure('confirmation_level_below_floor', 422);
      }
      if (lowering) {
        if (!store.state.mfaFresh) {
          return stepUp('/settings');
        }
        usedFreshMfa();
      }
      setSecurity({ userLevel: next });
      return HttpResponse.json(levelView(), { headers });
    }),
  ];
}
