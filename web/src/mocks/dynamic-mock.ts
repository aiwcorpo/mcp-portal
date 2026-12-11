import { http, HttpResponse, type HttpHandler, type JsonBodyType } from 'msw';
import type {
  ForeignServerView,
  Override,
  PendingConnection,
  PendingPolicies,
  ResourceTypeDeclaration,
  ScopeMappingEntry,
  ServerConfig,
  ServerConnection,
  ServiceAccountKeyStatus,
  SystemAdminView,
  TlsMode,
} from '../app/api/generated';
import { headerNameAllowed, headerTemplateValid } from '../app/features/admin/foreign-server';
import type { MockContext } from './m3-mock';
import type { MockStore } from './portal-mock';

/**
 * Mock layer of the 7.0.0 administration (CC-234, CC-235, CC-238, CC-239, CC-240): servers, systems, scope mapping,
 * overrides and the approval of policies. It knows no list of systems: every row is data that the mock starts with and the
 * administrator changes, as the gateway and the broker would keep it. The data lives in this module and in
 * sessionStorage (not in the cookie of the mock state, which has 4 KB), and `MockStore.reset` puts the seed back.
 */

export const RESERVED_SYSTEMS = [
  'gateway',
  'offboarding',
  'portal',
  'broker',
  'prometheus',
  'platform',
  'admin',
  'registry',
  'adapter',
  'internal',
  'ci',
];

/** What the broker checks for a Basic system: the base64 of a text with a colon in it. */
function isBasicCredential(value: string): boolean {
  try {
    return atob(value).includes(':');
  } catch {
    return false;
  }
}

const STORAGE_KEY = 'mcp-portal-mock-registry';
/** The gateway probes a server at most once in 5 s (C5). */
const REFRESH_INTERVAL_MS = 5000;
const MOCK_ADMIN_SUB = '3c1d6b7e-5a43-4f49-9d4f-0a7b1a1f2c11';

interface Versioned<T> {
  value: T;
  version: number;
}

interface Data {
  servers: Versioned<ServerConfig>[];
  systems: Versioned<SystemAdminView>[];
  /** What is known about the key of a service-account system. The key itself is never stored, not even in the mock. */
  keys: Record<string, ServiceAccountKeyStatus>;
  mapping: Versioned<ScopeMappingEntry[]>;
  overrides: Versioned<Override>[];
  /** The settings and the connector's report of each foreign server, by `serverId`; the version is the one of `servers`. */
  foreign: Record<string, ForeignServerView>;
}

/** A value of the right shape that differs per input, as the other mock hashes do; it is the hash of nothing. */
export function mockFingerprint(seed: string): string {
  let state = 0x811c9dc5;
  let hex = '';
  for (let round = 0; hex.length < 64; round += 1) {
    for (const char of `${seed}/${round}`) {
      state = Math.imul(state ^ char.charCodeAt(0), 0x01000193) >>> 0;
    }
    hex += state.toString(16).padStart(8, '0');
  }
  return `sha256:${hex.slice(0, 64)}`;
}

const MOCK_CHECKED_AT = '2026-11-08T09:30:00Z';

function mockCertificate(host: string, ca: boolean) {
  return {
    fingerprint: mockFingerprint(host),
    subject: `CN=${host}`,
    issuer: ca ? 'CN=Corp Issuing CA 2' : `CN=${host}`,
    sans: [host],
    notAfter: ca ? '2027-03-01T12:00:00Z' : '2027-11-08T00:00:00Z',
  };
}

function approvedConnection(tlsMode: TlsMode, host: string): ServerConnection {
  return {
    tlsMode,
    ...(tlsMode === 'plain'
      ? { fingerprint: null, subject: null, issuer: null, sans: [], notAfter: null }
      : mockCertificate(host, tlsMode === 'ca')),
    approvedBy: MOCK_ADMIN_SUB,
    approvedAt: '2026-11-06T10:00:00Z',
  };
}

function pendingConnectionOf(
  tlsMode: TlsMode,
  host: string,
  reason: PendingConnection['reason'],
  validatesAsCa: boolean,
  seed = host,
): PendingConnection {
  return {
    tlsMode,
    ...(tlsMode === 'plain'
      ? { fingerprint: null, subject: null, issuer: null, sans: [], notAfter: null }
      : { ...mockCertificate(host, validatesAsCa), fingerprint: mockFingerprint(seed) }),
    validatesAsCa,
    reason,
    detectedAt: MOCK_CHECKED_AT,
  };
}

const iso = (time: number): string => new Date(time).toISOString().replace(/\.\d{3}Z$/, 'Z');

type Probe =
  | { refused: string; message: string; manifestReason?: string }
  | { serverId: string; system: string; pending: PendingConnection };

/**
 * What the gateway would find at an address, decided by the address alone so that every refusal can be tried: loopback and
 * link-local hosts are refused, `http` needs the flag, a host with `notls`, `nomanifest` or `badmanifest` in its name fails
 * the way the word says, a name under `.corp.local` has a certificate that validates as `ca`, and any other `https` host
 * has one that can only be pinned. The system is the first label of the host without a leading `mcp-`.
 */
function probeOf(url: URL, allowPlainHttp: boolean): Probe {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (/^(127\.|0\.0\.0\.0$|169\.254\.|::1$|fe80:|localhost$)/i.test(host)) {
    return { refused: 'address_refused', message: `${host} is a loopback or link-local address` };
  }
  const plain = url.protocol === 'http:';
  if (plain && !allowPlainHttp) {
    return { refused: 'plain_http_not_allowed', message: 'http needs allowPlainHttp' };
  }
  if (!plain && host.includes('notls')) {
    return {
      refused: 'tls_handshake_failed',
      message: 'the server does not speak TLS on this port',
    };
  }
  if (host.includes('nomanifest')) {
    return {
      refused: 'manifest_unreachable',
      message: 'GET /.well-known/mcp-manifest answered 404',
    };
  }
  if (host.includes('badmanifest')) {
    return {
      refused: 'manifest_invalid',
      manifestReason: 'environment_mismatch',
      message: 'the manifest declares environment dev',
    };
  }
  const label = (host.split('.')[0] ?? '').replace(/^mcp-/, '').replace(/[^a-z0-9]/g, '');
  const system = /^[a-z][a-z0-9]{1,30}$/.test(label) ? label : 'newserver';
  if (RESERVED_SYSTEMS.includes(system)) {
    return { refused: 'system_reserved', message: `${system} is a reserved system id` };
  }
  if (system === 'wiki') {
    return { refused: 'namespace_conflict', message: 'the namespace Wiki belongs to mcp-docs' };
  }
  const ca = !plain && host.endsWith('.corp.local');
  return {
    serverId: `mcp-${system}`,
    system,
    pending: pendingConnectionOf(
      plain ? 'plain' : ca ? 'ca' : 'pinned',
      host,
      'first_connection',
      ca,
    ),
  };
}

function seedServer(
  serverId: string,
  system: string,
  extra: Partial<ServerConfig> = {},
): ServerConfig {
  const host = `${serverId}.internal`;
  return {
    serverId,
    system,
    internalUrl: `https://${host}:8443/mcp`,
    allowPlainHttp: false,
    status: 'connected',
    lastCheckedAt: MOCK_CHECKED_AT,
    lastError: null,
    connection: approvedConnection('ca', host),
    pendingConnection: null,
    credential: {
      required: true,
      acceptedTypes: ['user-oauth', 'user-secret'],
      type: 'user-oauth',
    },
    enabled: true,
    adapter: false,
    ...extra,
  };
}

function seedData(): Data {
  const oauth = (system: string, clientId: string) => ({
    clientId,
    authorizeUrl: `https://${system}.internal/oauth/authorize`,
    tokenUrl: `https://${system}.internal/oauth/token`,
    scopes: [`${system}.read`, `${system}.write`],
    clientSecretSet: true,
  });
  return {
    servers: [
      seedServer('mcp-confluence', 'confluence'),
      seedServer('mcp-jira', 'jira', {
        connection: approvedConnection('pinned', 'mcp-jira.internal'),
      }),
      seedServer('mcp-gitlab', 'gitlab', {
        internalUrl: 'http://mcp-gitlab:8080/mcp',
        allowPlainHttp: true,
        connection: approvedConnection('plain', 'mcp-gitlab'),
      }),
      seedServer('mcp-servicedesk', 'servicedesk', {
        credential: { required: true, acceptedTypes: ['service-account'], type: 'service-account' },
        status: 'unreachable',
        lastError: 'tls_handshake_failed',
      }),
      seedServer('mcp-opensearch', 'opensearch', {
        credential: { required: true, acceptedTypes: ['token-exchange'], type: 'token-exchange' },
        enabled: false,
        status: 'certificate_changed',
        lastError: 'certificate_changed',
        connection: approvedConnection('pinned', 'mcp-opensearch.internal'),
        pendingConnection: pendingConnectionOf(
          'pinned',
          'mcp-opensearch.internal',
          'certificate_changed',
          false,
          'mcp-opensearch.internal/renewed',
        ),
      }),
      seedServer('mcp-notes', 'notes', {
        internalUrl: 'https://10.20.0.15:9443/mcp',
        status: 'pending_approval',
        connection: null,
        pendingConnection: pendingConnectionOf('pinned', 'mcp-notes', 'first_connection', false),
      }),
    ].map((value) => ({ value, version: 1 })),
    systems: (
      [
        {
          system: 'confluence',
          displayName: 'Confluence',
          baseUrl: 'https://confluence.internal',
          adapter: 'atlassian-dc',
          product: 'confluence',
          supportedTypes: ['user-oauth', 'user-secret'],
          defaultType: 'user-oauth',
          secretScheme: 'Bearer',
          oauth: oauth('confluence', 'mcp-broker-confluence'),
        },
        {
          system: 'jira',
          displayName: 'Jira',
          baseUrl: 'https://jira.internal',
          adapter: 'atlassian-dc',
          product: 'jira',
          supportedTypes: ['user-oauth', 'user-secret'],
          defaultType: 'user-oauth',
          secretScheme: 'Bearer',
          oauth: oauth('jira', 'mcp-broker-jira'),
        },
        {
          system: 'gitlab',
          displayName: 'GitLab',
          baseUrl: 'https://gitlab.internal',
          adapter: 'gitlab',
          supportedTypes: ['user-oauth', 'user-secret'],
          defaultType: 'user-oauth',
          secretScheme: 'Bearer',
          oauth: oauth('gitlab', 'mcp-broker-gitlab'),
        },
        {
          system: 'servicedesk',
          displayName: 'Service Desk',
          baseUrl: 'https://servicedesk.internal/api',
          adapter: 'generic-rest',
          supportedTypes: ['service-account'],
          defaultType: 'service-account',
          secretScheme: 'Bearer',
          serviceAccountKey: { state: 'missing' },
        },
        {
          system: 'wiki',
          displayName: 'Wiki',
          baseUrl: 'https://wiki.internal',
          adapter: 'generic-rest',
          supportedTypes: ['user-secret'],
          defaultType: 'user-secret',
          secretScheme: 'Bearer',
        },
        {
          system: 'opensearch',
          displayName: 'OpenSearch',
          baseUrl: 'https://opensearch.internal',
          adapter: 'opensearch',
          supportedTypes: ['token-exchange'],
          defaultType: 'token-exchange',
          secretScheme: 'Bearer',
          exchangeAudience: 'opensearch',
          oauth: { clientId: 'mcp-broker-opensearch', scopes: ['search'], clientSecretSet: true },
        },
      ] satisfies SystemAdminView[]
    ).map((value) => ({ value, version: 1 })),
    keys: {},
    mapping: {
      value: [
        { group: 'mcp-jira-proj-ABC', scopes: ['Jira::Project/ABC'] },
        {
          group: 'mcp-team-platform',
          scopes: ['Jira::Project/PLAT', 'Confluence::Space/PLATFORM'],
        },
      ],
      version: 1,
    },
    foreign: {},
    overrides: [
      {
        value: {
          id: 'override-block-drop-table',
          target: 'gateway',
          text: '@id("override-block-drop-table")\nforbid (principal, action == Action::"call", resource is Tool)\nwhen { resource.name == "drop_table" };',
          setBy: MOCK_ADMIN_SUB,
          setAt: '2026-11-06T09:30:00Z',
        },
        version: 1,
      },
    ],
  };
}

const registries = new WeakMap<MockStore, Data>();
const foreignAdders = new WeakMap<
  MockStore,
  (
    system: string,
    foreignUrl: string,
    allowPlain: boolean,
    auth: ForeignServerView['auth'],
    tools?: unknown,
  ) => ServerConfig
>();

/** Test and demo hook: a foreign server that is already added, waiting for the approval of its connection and tools. */
export function seedForeignServer(
  store: MockStore,
  system: string,
  foreignUrl = `https://${system}.corp.local/mcp`,
  auth: ForeignServerView['auth'] = {
    mode: 'user-secret',
    header: { name: 'Authorization', template: 'Bearer {credential}' },
  },
): ServerConfig {
  const add = foreignAdders.get(store);
  if (!add) {
    throw new Error('the dynamic mock is not installed');
  }
  return add(system, foreignUrl, foreignUrl.startsWith('http:'), auth);
}

function load(): Data {
  try {
    const raw = typeof sessionStorage === 'undefined' ? null : sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const stored = JSON.parse(raw) as Data;
      return { ...stored, keys: stored.keys ?? {}, foreign: stored.foreign ?? {} };
    }
  } catch {
    // Storage blocked or damaged: start from the seed.
  }
  return seedData();
}

function save(data: Data): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // The data stays in memory for this page.
  }
}

export interface PolicyFixture {
  approved: PendingPolicies['approvedPolicies'];
  approvedTypes: ResourceTypeDeclaration[] | null;
  pending: PendingPolicies['pendingPolicies'];
  pendingTypes: ResourceTypeDeclaration[];
  hash: string;
  version: string;
  source: 'manifest' | 'server';
}

const JIRA_SCHEMA = (extra: string) => `namespace Jira {
  entity Project { key: String, category: String, scopes: Set<ResourceScope> };
  entity Issue in [Project] { key: String, project: Project, scopes: Set<ResourceScope> };
  action "read", "update"${extra} appliesTo { principal: [User], resource: [Project, Issue], context: RequestContext };
}`;

const JIRA_READ = `@id("jira-read")
permit (principal in UserGroup::"mcp-jira-read", action == Jira::Action::"read", resource);
`;

/** The pending declarations narrow the scope pattern of a Jira project: approving them can invalidate mapping entries. */
const APPROVED_JIRA_SCOPE = '^[A-Z]{2,10}$';
const PENDING_JIRA_SCOPE = '^[A-Z]{2,3}$';

const JIRA_TYPES: ResourceTypeDeclaration[] = [
  {
    type: 'Jira::Project',
    attributes: ['key', 'category'],
    idPattern: '^[A-Z][A-Z0-9_]{1,9}$',
    scopePattern: PENDING_JIRA_SCOPE,
    earlyScopeCheck: true,
    classification: { attribute: 'category', kind: 'string', required: true },
  },
  {
    type: 'Jira::Issue',
    attributes: ['key'],
    parent: 'Jira::Project',
    parentAttribute: 'project',
    idPattern: '^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]{0,9}$',
  },
];

/** Not hashes of anything: values of the right shape that differ per fixture, as the other mock hashes do. */
const HASH_JIRA = 'sha256:12573bd466924c3e35d2a79ca0c6257f4c7663c9d188510593b08dd3867220f8';
const HASH_NOTES = 'sha256:7d0e3c1b5a9f4e2d8c6b1a0f3e5d7c9b2a4f6e8d0c1b3a5f7e9d2c4b6a8f0e1d';

/** The servers whose policies wait for approval when `?mockPolicies=in`: one changed (Jira), one new (Notes). */
export const POLICY_FIXTURES: Record<string, PolicyFixture> = {
  'mcp-jira': {
    approved: {
      namespace: 'Jira',
      schema: JIRA_SCHEMA(''),
      files: [{ name: 'read.cedar', text: JIRA_READ }],
    },
    approvedTypes: JIRA_TYPES.map((type) =>
      type.type === 'Jira::Project' ? { ...type, scopePattern: APPROVED_JIRA_SCOPE } : type,
    ),
    pending: {
      namespace: 'Jira',
      schema: JIRA_SCHEMA(', "delete"'),
      files: [
        {
          name: 'delete.cedar',
          text: '@id("jira-delete")\npermit (principal in UserGroup::"mcp-jira-destructive", action == Jira::Action::"delete", resource);\n',
        },
        { name: 'read.cedar', text: JIRA_READ },
      ],
    },
    pendingTypes: JIRA_TYPES,
    hash: HASH_JIRA,
    version: '1.4.0',
    source: 'manifest',
  },
  'mcp-notes': {
    approved: null,
    approvedTypes: null,
    pending: {
      namespace: 'Notes',
      schema: `namespace Notes {
  entity Folder { name: String, scopes: Set<ResourceScope> };
  action "read" appliesTo { principal: [User], resource: [Folder], context: RequestContext };
}`,
      files: [
        {
          name: 'read.cedar',
          text: '@id("notes-read")\npermit (principal in UserGroup::"mcp-notes-read", action == Notes::Action::"read", resource);\n',
        },
      ],
    },
    pendingTypes: [
      {
        type: 'Notes::Folder',
        attributes: ['name'],
        idPattern: '^[a-z][a-z0-9-]{0,40}$',
        scopePattern: '^[a-z][a-z0-9-]{0,40}$',
      },
    ],
    hash: HASH_NOTES,
    version: '0.1.0',
    source: 'server',
  },
};

/** What the registered servers of the mock have declared and had approved before this scenario's pending policies. */
const BASE_APPROVED: Record<string, ResourceTypeDeclaration[]> = {
  'mcp-jira': POLICY_FIXTURES['mcp-jira'].approvedTypes ?? [],
  'mcp-confluence': [
    {
      type: 'Confluence::Space',
      attributes: ['key'],
      idPattern: '^[A-Z][A-Z0-9]{1,9}$',
      scopePattern: '^[A-Z][A-Z0-9]{1,9}$',
    },
  ],
  'mcp-gitlab': [
    {
      type: 'GitLab::Project',
      attributes: ['path'],
      idPattern: '^[a-z0-9][a-z0-9._/-]{0,200}$',
      scopePattern: '^[a-z0-9][a-z0-9._/-]{0,200}$',
    },
  ],
};

/** The approved declarations of a server, or null while nothing is approved (CC-243 getAdminServerPolicies). */
function approvedTypesOf(
  serverId: string,
  approvedPolicies: readonly string[],
): ResourceTypeDeclaration[] | null {
  const fixture = POLICY_FIXTURES[serverId];
  if (fixture && approvedPolicies.includes(serverId)) {
    return fixture.pendingTypes;
  }
  return BASE_APPROVED[serverId] ?? null;
}

/** What the gateway has registered as grantable, by type, for the validation of the scope mapping. */
function grantable(approvedPolicies: readonly string[]): Map<string, string | null> {
  const types = new Map<string, string | null>();
  for (const serverId of new Set([
    ...Object.keys(BASE_APPROVED),
    ...Object.keys(POLICY_FIXTURES),
  ])) {
    for (const declaration of approvedTypesOf(serverId, approvedPolicies) ?? []) {
      types.set(declaration.type, declaration.scopePattern ?? null);
    }
  }
  return types;
}

const SERVER_PATTERN =
  /^mcp-(?!(?:gateway|offboarding|portal|broker|prometheus|platform|admin|registry|adapter|internal|ci)$)[a-z][a-z0-9]{1,30}$/;
const SYSTEM_PATTERN =
  /^(?!(?:gateway|offboarding|portal|broker|prometheus|platform|admin|registry|adapter|internal|ci)$)[a-z][a-z0-9]{1,30}$/;
const OVERRIDE_PATTERN = /^override-[a-z0-9][a-z0-9-]{0,54}$/;
/** `displayName` of a system: 1 to 64 characters without control or format characters (CC-243). */
const DISPLAY_NAME = /^(?!.*[\p{Cc}\p{Cf}]).{1,64}$/su;

const etagOf = (version: number): string => `"v${version}"`;

const CONNECTOR_URL = 'https://connector.platform.internal:8443';
const ADD_FIELDS = [
  'system',
  'foreignUrl',
  'allowPlainHttp',
  'auth',
  'discovery',
  'tools',
  'resources',
  'resourceTemplates',
  'prompts',
  'schemaLimits',
  'limits',
  'adoptServer',
];
const PATCH_FIELDS = [
  'enabled',
  'auth',
  'discovery',
  'tools',
  'resources',
  'resourceTemplates',
  'prompts',
  'schemaLimits',
  'limits',
];
const FOREIGN_AUTH_MODES = ['none', 'user-secret', 'service-account', 'token-exchange'];

/** The closed shape of a foreign add or patch body: null when it fits, else the 400 the gateway answers. */
function foreignShape(
  body: Record<string, unknown> | null,
  allowed: readonly string[],
  adding: boolean,
): Response | undefined {
  const bad = (): Response =>
    new Response(JSON.stringify({ error: 'invalid_request' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  if (!body || Object.keys(body).some((key) => !allowed.includes(key))) {
    return bad();
  }
  if (!adding && Object.keys(body).length === 0) {
    return bad();
  }
  if ('enabled' in body && typeof body['enabled'] !== 'boolean') {
    return bad();
  }
  if ('auth' in body || adding) {
    const auth = body['auth'] as Record<string, unknown> | undefined;
    if (
      !auth ||
      typeof auth !== 'object' ||
      !FOREIGN_AUTH_MODES.includes(String(auth['mode'])) ||
      Object.keys(auth).some(
        (key) => !['mode', 'header', 'noneAcknowledged', 'noneAgentsAllowed'].includes(key),
      )
    ) {
      return bad();
    }
  }
  if (adding) {
    const url = typeof body['foreignUrl'] === 'string' ? body['foreignUrl'] : '';
    if (
      !/^[a-z][a-z0-9]{1,30}$/.test(String(body['system'])) ||
      !URL.canParse(url) ||
      url.length > 255 ||
      !/^https?:$/.test(new URL(url).protocol) ||
      new URL(url).search !== '' ||
      new URL(url).hash !== '' ||
      new URL(url).username !== ''
    ) {
      return bad();
    }
  }
  return undefined;
}

/** `ForeignAuth` rules of the gateway: none needs the acknowledgement and no header; the other modes need a header. */
function foreignAuthProblem(auth: ForeignServerView['auth']): Response | undefined {
  const reject = (reason: string): Response =>
    HttpResponse.json({ error: 'server_rejected', reason, message: reason }, { status: 422 });
  if (auth.mode === 'none') {
    if (auth.header) {
      return reject('header_not_applicable');
    }
    return auth.noneAcknowledged === true ? undefined : reject('none_not_acknowledged');
  }
  if (!auth.header) {
    return reject('header_required');
  }
  if (!headerNameAllowed(auth.header.name)) {
    return reject('header_name_not_allowed');
  }
  return headerTemplateValid(auth.header.template) ? undefined : reject('header_template_invalid');
}

function foreignCredential(mode: ForeignServerView['auth']['mode']): ServerConfig['credential'] {
  return mode === 'none'
    ? { required: false, acceptedTypes: [] }
    : { required: true, acceptedTypes: [mode], type: mode };
}

/** Handlers of the administrator's registry screens; the registry view itself is in admin-mock. */
export function createDynamicAdminHandlers(store: MockStore, ctx: MockContext): HttpHandler[] {
  const { at } = ctx;
  let data = load();
  registries.set(store, data);
  store.onReset.push(() => {
    data = seedData();
    registries.set(store, data);
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // Nothing to remove.
    }
  });

  const baseHeaders = { 'X-Request-Id': ctx.requestId };
  const refused = (): Response | undefined => {
    const gone = ctx.unauthenticated();
    if (gone) {
      return gone;
    }
    return store.state.admin ? undefined : ctx.failure('access_denied', 403);
  };
  const unavailable = (): Response | undefined =>
    store.state.scenario === 'errors' ? ctx.failure('upstream_unavailable', 503) : undefined;
  const reject = (
    error: string,
    reason: string,
    message: string,
    manifestReason?: string,
  ): Response =>
    HttpResponse.json(
      { error, reason, ...(manifestReason ? { manifestReason } : {}), message },
      { status: 422, headers: baseHeaders },
    );
  const lastRefresh = new Map<string, number>();
  const json = (body: JsonBodyType, status: number, version?: number): Response =>
    HttpResponse.json(body, {
      status,
      headers: version === undefined ? baseHeaders : { ...baseHeaders, ETag: etagOf(version) },
    });
  const stepUp = (page: string): Response =>
    HttpResponse.json(
      {
        error: 'step_up_required',
        stepUpUrl: `/api/v1/auth/login?stepUp=true&returnPath=${page}`,
        requestId: ctx.requestId,
      },
      { status: 401, headers: baseHeaders },
    );
  /** One fresh MFA covers one operation, like the other mock operations that need it. */
  const needsMfa = (page: string): Response | undefined => {
    if (!store.state.mfaFresh) {
      return stepUp(page);
    }
    store.update({ mfaFresh: false });
    return undefined;
  };
  const commit = (): void => save(data);
  /** If-Match: absent is 428, different from the stored ETag is 412. */
  const precondition = (request: Request, version: number): Response | undefined => {
    const header = request.headers.get('If-Match');
    if (!header) {
      return ctx.failure('precondition_required', 428);
    }
    // A header that is no entity tag is a malformed request, not a stale one (CC-243).
    if (!/^(?:W\/)?"[^"]*"$/.test(header)) {
      return ctx.failure('invalid_request', 400);
    }
    return header === etagOf(version) ? undefined : ctx.failure('precondition_failed', 412);
  };
  /** A path identifier that does not fit its pattern is 400 invalid_request, never 404 (CC-243). */
  const invalidPathId = (request: Request): Response | undefined => {
    const path = new URL(request.url).pathname;
    const checks: [RegExp, RegExp][] = [
      [/\/admin\/servers\/([^/]+)(?:\/connection\/approve|\/refresh)?$/, SERVER_PATTERN],
      [/\/admin\/foreign-servers\/([^/]+)$/, SERVER_PATTERN],
      [/\/admin\/systems\/([^/]+)(?:\/service-account-key)?$/, SYSTEM_PATTERN],
      [/\/admin\/policy\/overrides\/([^/]+)$/, OVERRIDE_PATTERN],
      [/\/admin\/registry\/servers\/([^/]+)\/policies(?:\/pending|\/approve)?$/, SERVER_PATTERN],
    ];
    for (const [route, pattern] of checks) {
      const id = route.exec(path)?.[1];
      if (id !== undefined && !pattern.test(decodeURIComponent(id))) {
        return ctx.failure('invalid_request', 400);
      }
    }
    return undefined;
  };
  const guard = (
    request: Request,
    cookies: Record<string, string>,
    write: boolean,
  ): Response | undefined => {
    if (write && !ctx.csrfValid(request, cookies)) {
      return HttpResponse.json(
        { error: 'csrf_invalid', requestId: ctx.requestId },
        { status: 403, headers: baseHeaders },
      );
    }
    return refused() ?? invalidPathId(request) ?? unavailable();
  };

  const serverOf = (id: string) => data.servers.find((entry) => entry.value.serverId === id);
  const systemOf = (id: string) => data.systems.find((entry) => entry.value.system === id);
  const overrideOf = (id: string) => data.overrides.find((entry) => entry.value.id === id);

  const credentialProblem = (credential: ServerConfig['credential']): Response | undefined => {
    if (credential.type !== undefined && !credential.acceptedTypes.includes(credential.type)) {
      return reject(
        'server_rejected',
        'credential_type_not_accepted',
        'type must be one of acceptedTypes',
      );
    }
    const service = credential.acceptedTypes.includes('service-account');
    if (
      service &&
      credential.acceptedTypes.some((type) => type === 'user-oauth' || type === 'user-secret')
    ) {
      return reject(
        'server_rejected',
        'credential_types_mixed',
        'service-account cannot be mixed with user types',
      );
    }
    return undefined;
  };

  /** Registers a foreign server the way the gateway does after the connector accepted it; the add handler and the tests use it. */
  const addForeign = (
    system: string,
    foreignUrl: string,
    allowPlain: boolean,
    auth: ForeignServerView['auth'],
    tools?: unknown,
  ): ServerConfig => {
    const serverId = `mcp-${system}`;
    const existing = serverOf(serverId);
    if (existing) {
      return existing.value;
    }
    const url = new URL(foreignUrl);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const plain = url.protocol === 'http:';
    const ca = !plain && host.endsWith('.corp.local');
    const now = iso(Date.now());
    const value = seedServer(serverId, system, {
      internalUrl: `${CONNECTOR_URL}/s/${serverId}/mcp`,
      allowPlainHttp: allowPlain,
      adapter: true,
      status: 'pending_approval',
      lastCheckedAt: now,
      connection: null,
      pendingConnection: pendingConnectionOf(
        plain ? 'plain' : ca ? 'ca' : 'pinned',
        host,
        'first_connection',
        ca,
      ),
      credential: foreignCredential(auth.mode),
      kind: 'foreign',
      foreign: { foreignUrl, allowPlainHttp: allowPlain, authMode: auth.mode },
    });
    data.servers.push({ value, version: 1 });
    data.foreign[serverId] = {
      serverId,
      system,
      foreignUrl,
      allowPlainHttp: allowPlain,
      enabled: true,
      auth,
      tools: (tools as ForeignServerView['tools'] | undefined) ?? {},
      resources: {},
      resourceTemplates: {},
      prompts: {},
      schemaLimits: {},
      limits: {},
      configId: crypto.randomUUID(),
      configRevision: 1,
      lastPushAt: now,
      foreign: {
        status: 'ok',
        checkedAt: now,
        certificate: plain ? null : { ...mockCertificate(host, ca), validatesAsCa: ca },
      },
      catalog: {
        status: host.includes('slowcatalog') ? 'pending' : 'ready',
        builtAt: host.includes('slowcatalog') ? null : now,
        skipped: 1,
      },
    };
    store.update({ foreignServers: [...store.state.foreignServers, serverId] });
    commit();
    return value;
  };
  foreignAdders.set(store, addForeign);

  return [
    http.get(at('/api/v1/admin/servers'), ({ request, cookies }) => {
      const denied = guard(request, cookies, false);
      return (
        denied ??
        json(
          data.servers.map((entry) => entry.value),
          200,
        )
      );
    }),
    http.post(at('/api/v1/admin/servers'), async ({ request, cookies }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const address = typeof body?.['internalUrl'] === 'string' ? body['internalUrl'] : '';
      const allowed = ['internalUrl', 'allowPlainHttp', 'credential', 'expectedSystem'];
      if (
        !body ||
        Object.keys(body).some((key) => !allowed.includes(key)) ||
        !/^https?:\/\//.test(address)
      ) {
        return ctx.failure('invalid_request', 400);
      }
      const url = URL.canParse(address) ? new URL(address) : null;
      if (!url) {
        return ctx.failure('invalid_request', 400);
      }
      const probe = probeOf(url, body['allowPlainHttp'] === true);
      if ('refused' in probe) {
        return reject('server_rejected', probe.refused, probe.message, probe.manifestReason);
      }
      const expected = body['expectedSystem'];
      if (typeof expected === 'string' && expected !== probe.system) {
        return reject(
          'server_rejected',
          'system_mismatch',
          `the manifest claims ${probe.system}, not ${expected}`,
        );
      }
      if (serverOf(probe.serverId)) {
        return ctx.failure('server_exists', 409);
      }
      const mfa = needsMfa('/admin/servers');
      if (mfa) {
        return mfa;
      }
      const value = seedServer(probe.serverId, probe.system, {
        internalUrl: address,
        allowPlainHttp: body['allowPlainHttp'] === true,
        status: 'pending_approval',
        lastCheckedAt: iso(Date.now()),
        connection: null,
        pendingConnection: probe.pending,
        credential: (body['credential'] as ServerConfig['credential'] | undefined) ?? {
          required: true,
          acceptedTypes: ['user-oauth'],
          type: 'user-oauth',
        },
      });
      data.servers.push({ value, version: 1 });
      commit();
      return json(value, 201, 1);
    }),
    http.post(
      at('/api/v1/admin/servers/:serverId/connection/approve'),
      async ({ request, cookies, params }) => {
        const denied = guard(request, cookies, true);
        if (denied) {
          return denied;
        }
        const entry = serverOf(String(params['serverId']));
        if (!entry) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const body = (await request.json().catch(() => null)) as {
          tlsMode?: TlsMode;
          fingerprint?: string | null;
        } | null;
        const modes = ['ca', 'pinned', 'plain'];
        if (
          !body ||
          !modes.includes(String(body.tlsMode)) ||
          !('fingerprint' in body) ||
          (body.fingerprint !== null && !/^sha256:[0-9a-f]{64}$/.test(String(body.fingerprint)))
        ) {
          return ctx.failure('invalid_request', 400);
        }
        const pending = entry.value.pendingConnection;
        if (!pending) {
          return ctx.failure('no_pending_connection', 409);
        }
        if (body.fingerprint !== pending.fingerprint) {
          return ctx.failure('connection_changed', 409);
        }
        const allowed =
          body.tlsMode === pending.tlsMode ||
          (body.tlsMode === 'pinned' && pending.tlsMode === 'ca');
        if (!allowed) {
          return reject(
            'server_rejected',
            'tls_mode_not_allowed',
            'the certificate does not allow this mode',
          );
        }
        const mfa = needsMfa('/admin');
        if (mfa) {
          return mfa;
        }
        const certificate = {
          fingerprint: pending.fingerprint,
          subject: pending.subject,
          issuer: pending.issuer,
          sans: pending.sans,
          notAfter: pending.notAfter,
        };
        entry.value = {
          ...entry.value,
          status: 'connected',
          lastError: null,
          lastCheckedAt: iso(Date.now()),
          connection: {
            ...certificate,
            tlsMode: body.tlsMode as TlsMode,
            approvedBy: MOCK_ADMIN_SUB,
            approvedAt: iso(Date.now()),
          },
          pendingConnection: null,
        };
        entry.version += 1;
        commit();
        return json(entry.value, 200, entry.version);
      },
    ),
    http.post(at('/api/v1/admin/servers/:serverId/refresh'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const id = String(params['serverId']);
      const entry = serverOf(id);
      if (!entry) {
        return ctx.failure('not_found_or_denied', 404);
      }
      const now = Date.now();
      if (now - (lastRefresh.get(id) ?? 0) < REFRESH_INTERVAL_MS) {
        return HttpResponse.json(
          { error: 'refresh_too_frequent', requestId: ctx.requestId },
          { status: 429, headers: { ...baseHeaders, 'Retry-After': '5' } },
        );
      }
      lastRefresh.set(id, now);
      entry.value = { ...entry.value, lastCheckedAt: iso(now) };
      const reported = data.foreign[id];
      if (reported) {
        data.foreign[id] = {
          ...reported,
          lastPushAt: iso(now),
          foreign: reported.foreign && { ...reported.foreign, checkedAt: iso(now) },
          catalog: reported.catalog && { ...reported.catalog, status: 'ready', builtAt: iso(now) },
        };
      }
      entry.version += 1;
      commit();
      return json(entry.value, 200, entry.version);
    }),
    http.get(at('/api/v1/admin/servers/:serverId'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, false);
      const entry = serverOf(String(params['serverId']));
      return (
        denied ??
        (entry ? json(entry.value, 200, entry.version) : ctx.failure('not_found_or_denied', 404))
      );
    }),
    http.patch(at('/api/v1/admin/servers/:serverId'), async ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const entry = serverOf(String(params['serverId']));
      if (!entry) {
        return ctx.failure('not_found_or_denied', 404);
      }
      const missing = precondition(request, entry.version);
      if (missing) {
        return missing;
      }
      const patch = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (
        !patch ||
        ['tlsName', 'adapter', 'internalUrl', 'allowPlainHttp'].some((field) => field in patch)
      ) {
        return ctx.failure('invalid_request', 400);
      }
      if (entry.value.kind === 'foreign' && Object.keys(patch).some((key) => key !== 'enabled')) {
        return reject(
          'server_rejected',
          'foreign_server_managed',
          'a foreign server is changed through updateAdminForeignServer',
        );
      }
      const onlyDisable = Object.keys(patch).length === 1 && patch['enabled'] === false;
      if (!onlyDisable) {
        const mfa = needsMfa('/admin/servers');
        if (mfa) {
          return mfa;
        }
      }
      const value = { ...entry.value, ...patch } as ServerConfig;
      const problem = credentialProblem(value.credential);
      if (problem) {
        return problem;
      }
      entry.value = value;
      const reported = data.foreign[value.serverId];
      if (reported) {
        data.foreign[value.serverId] = { ...reported, enabled: value.enabled };
      }
      entry.version += 1;
      commit();
      return json(value, 200, entry.version);
    }),
    http.delete(at('/api/v1/admin/servers/:serverId'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const id = String(params['serverId']);
      if (!serverOf(id)) {
        return ctx.failure('not_found_or_denied', 404);
      }
      const mfa = needsMfa('/admin/servers');
      if (mfa) {
        return mfa;
      }
      data.servers = data.servers.filter((entry) => entry.value.serverId !== id);
      delete data.foreign[id];
      store.update({ foreignServers: store.state.foreignServers.filter((known) => known !== id) });
      commit();
      return new HttpResponse(null, { status: 204, headers: baseHeaders });
    }),

    http.post(at('/api/v1/admin/foreign-servers'), async ({ request, cookies }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      // The gateway asks for the fresh MFA before it reads the body. The mock spends it only on success, so that a
      // refused attempt does not send the administrator to the IdP again.
      if (!store.state.mfaFresh) {
        return stepUp('/admin/servers/foreign/new');
      }
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const shape = foreignShape(body, ADD_FIELDS, true);
      if (!body || shape) {
        return shape ?? ctx.failure('invalid_request', 400);
      }
      const system = String(body['system']);
      const url = new URL(String(body['foreignUrl']));
      const allowPlain = body['allowPlainHttp'] === true;
      const auth = body['auth'] as ForeignServerView['auth'];
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (/^(127\.|0\.0\.0\.0$|169\.254\.|::1$|fe80:|localhost$)/i.test(host)) {
        return reject(
          'server_rejected',
          'address_refused',
          `${host} is a loopback or link-local address`,
        );
      }
      const plain = url.protocol === 'http:';
      if (plain && !allowPlain) {
        return reject('server_rejected', 'plain_http_not_allowed', 'http needs allowPlainHttp');
      }
      const authProblem = foreignAuthProblem(auth);
      if (authProblem) {
        return authProblem;
      }
      if (RESERVED_SYSTEMS.includes(system)) {
        return reject('server_rejected', 'system_reserved', `${system} is a reserved system id`);
      }
      if (auth.mode !== 'none') {
        const brokered = data.systems.find((entry) => entry.value.system === system)?.value;
        if (!brokered?.supportedTypes.includes(auth.mode)) {
          return reject(
            'server_rejected',
            'credential_mode_not_configured',
            `the broker has no system ${system} that supports ${auth.mode}`,
          );
        }
      }
      const serverId = `mcp-${system}`;
      if (serverOf(serverId)) {
        return ctx.failure('server_exists', 409);
      }
      if (host.includes('unreachable')) {
        return reject('server_rejected', 'foreign_unreachable', 'the connector got no answer');
      }
      if (host.includes('refused')) {
        return reject(
          'server_rejected',
          'foreign_address_refused',
          'the connector refuses this address',
        );
      }
      if (!plain && host.includes('notls')) {
        return reject('server_rejected', 'foreign_tls_handshake_failed', 'no TLS on this port');
      }
      if (host.includes('badconfig')) {
        return HttpResponse.json(
          {
            error: 'server_rejected',
            reason: 'config_rejected',
            connectorReason: 'limits_over_budget',
            message: 'the connector refused the limits',
          },
          { status: 422, headers: baseHeaders },
        );
      }
      store.update({ mfaFresh: false });
      const value = addForeign(system, String(body['foreignUrl']), allowPlain, auth, body['tools']);
      return json(value, 201, 1);
    }),
    http.get(at('/api/v1/admin/foreign-servers/:serverId'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, false);
      if (denied) {
        return denied;
      }
      const id = String(params['serverId']);
      const view = data.foreign[id];
      const entry = serverOf(id);
      return view && entry
        ? json(view, 200, entry.version)
        : ctx.failure('not_found_or_denied', 404);
    }),
    http.patch(
      at('/api/v1/admin/foreign-servers/:serverId'),
      async ({ request, cookies, params }) => {
        const denied = guard(request, cookies, true);
        if (denied) {
          return denied;
        }
        const id = String(params['serverId']);
        const entry = serverOf(id);
        const view = data.foreign[id];
        if (!entry || !view) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const missing = precondition(request, entry.version);
        if (missing) {
          return missing;
        }
        const patch = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        const shape = foreignShape(patch, PATCH_FIELDS, false);
        if (!patch || shape) {
          return shape ?? ctx.failure('invalid_request', 400);
        }
        const onlyDisable = Object.keys(patch).length === 1 && patch['enabled'] === false;
        if (!onlyDisable) {
          const mfa = needsMfa(`/admin/servers/foreign/${id}`);
          if (mfa) {
            return mfa;
          }
        }
        let next: ForeignServerView = { ...view };
        if (typeof patch['enabled'] === 'boolean') {
          next = { ...next, enabled: patch['enabled'] };
        }
        if (patch['auth']) {
          const auth = patch['auth'] as ForeignServerView['auth'];
          const authProblem = foreignAuthProblem(auth);
          if (authProblem) {
            return authProblem;
          }
          next = { ...next, auth };
        }
        if (patch['tools']) {
          next = { ...next, tools: patch['tools'] as ForeignServerView['tools'] };
        }
        const now = iso(Date.now());
        data.foreign[id] = { ...next, configRevision: view.configRevision + 1, lastPushAt: now };
        entry.value = {
          ...entry.value,
          enabled: next.enabled,
          credential: foreignCredential(next.auth.mode),
          foreign: entry.value.foreign && { ...entry.value.foreign, authMode: next.auth.mode },
        };
        entry.version += 1;
        commit();
        return json(data.foreign[id], 200, entry.version);
      },
    ),

    http.get(at('/api/v1/admin/policy/scope-mapping'), ({ request, cookies }) => {
      const denied = guard(request, cookies, false);
      return denied ?? json({ scopeMapping: data.mapping.value }, 200, data.mapping.version);
    }),
    http.put(at('/api/v1/admin/policy/scope-mapping'), async ({ request, cookies }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const missing = precondition(request, data.mapping.version);
      if (missing) {
        return missing;
      }
      const body = (await request.json().catch(() => null)) as {
        scopeMapping?: ScopeMappingEntry[];
      } | null;
      if (!body || !Array.isArray(body.scopeMapping)) {
        return ctx.failure('invalid_request', 400);
      }
      const types = grantable(store.state.policiesApproved);
      const groups = new Set<string>();
      for (const entry of body.scopeMapping) {
        if (groups.has(entry.group)) {
          return reject(
            'scope_mapping_rejected',
            'group_duplicate',
            `${entry.group} appears twice`,
          );
        }
        groups.add(entry.group);
        for (const scope of entry.scopes) {
          const slash = scope.indexOf('/');
          const type = scope.slice(0, slash);
          const local = scope.slice(slash + 1);
          if (!types.has(type)) {
            return reject(
              'scope_mapping_rejected',
              'unknown_resource_type',
              `${scope} names a type that no registered server declares`,
            );
          }
          const pattern = types.get(type);
          if (!pattern) {
            return reject(
              'scope_mapping_rejected',
              'scope_not_grantable',
              `${type} has no scopePattern`,
            );
          }
          if (!new RegExp(pattern).test(local)) {
            return reject(
              'scope_mapping_rejected',
              'scope_invalid',
              `${local} does not match ${pattern}`,
            );
          }
        }
      }
      const mfa = needsMfa('/admin/scope-mapping');
      if (mfa) {
        return mfa;
      }
      data.mapping.value = body.scopeMapping;
      data.mapping.version += 1;
      commit();
      return json({ scopeMapping: data.mapping.value }, 200, data.mapping.version);
    }),

    http.get(at('/api/v1/admin/policy/overrides'), ({ request, cookies }) => {
      const denied = guard(request, cookies, false);
      return (
        denied ??
        json(
          data.overrides.map((entry) => entry.value),
          200,
        )
      );
    }),
    http.get(at('/api/v1/admin/policy/overrides/:id'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, false);
      const entry = overrideOf(String(params['id']));
      return (
        denied ??
        (entry ? json(entry.value, 200, entry.version) : ctx.failure('not_found_or_denied', 404))
      );
    }),
    http.put(at('/api/v1/admin/policy/overrides/:id'), async ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const id = String(params['id']);
      const body = (await request.json().catch(() => null)) as {
        target?: string;
        text?: string;
      } | null;
      if (!body || typeof body.target !== 'string' || typeof body.text !== 'string') {
        return ctx.failure('invalid_request', 400);
      }
      const existing = overrideOf(id);
      if (existing) {
        const missing = precondition(request, existing.version);
        if (missing) {
          return missing;
        }
      } else if (request.headers.get('If-None-Match') !== '*') {
        return ctx.failure('precondition_required', 428);
      }
      if (!/^\s*@id\("[^"]*"\)\s*forbid\b/.test(body.text) && /\bpermit\b/.test(body.text)) {
        return reject('override_rejected', 'not_forbid', 'an override is forbid only');
      }
      if (!body.text.includes(`@id("${id}")`)) {
        return reject('override_rejected', 'id_mismatch', `the @id of the text is not ${id}`);
      }
      if (body.target.startsWith('mcp-') && !serverOf(body.target)) {
        return reject(
          'override_rejected',
          'target_unknown',
          `${body.target} is not in the registry`,
        );
      }
      if (body.target === 'gateway' && !body.text.includes('Action::"call"')) {
        return reject(
          'override_rejected',
          'target_mismatch',
          'a gateway override decides the call action on Tool',
        );
      }
      // A weaker text widens access like a removal: replacing needs a fresh MFA, creating does not (CC-243).
      if (existing) {
        const mfa = needsMfa('/admin/overrides');
        if (mfa) {
          return mfa;
        }
      }
      const value: Override = {
        id,
        target: body.target,
        text: body.text,
        setBy: MOCK_ADMIN_SUB,
        setAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      };
      if (existing) {
        existing.value = value;
        existing.version += 1;
      } else {
        data.overrides.push({ value, version: 1 });
      }
      commit();
      return json(value, 200, (existing ?? overrideOf(id))!.version);
    }),
    http.delete(at('/api/v1/admin/policy/overrides/:id'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const entry = overrideOf(String(params['id']));
      if (!entry) {
        return ctx.failure('not_found_or_denied', 404);
      }
      const missing = precondition(request, entry.version);
      if (missing) {
        return missing;
      }
      const mfa = needsMfa('/admin/overrides');
      if (mfa) {
        return mfa;
      }
      data.overrides = data.overrides.filter((candidate) => candidate !== entry);
      commit();
      return new HttpResponse(null, { status: 204, headers: baseHeaders });
    }),

    http.get(
      at('/api/v1/admin/registry/servers/:serverId/policies'),
      ({ request, cookies, params }) => {
        const denied = guard(request, cookies, false);
        if (denied) {
          return denied;
        }
        const id = String(params['serverId']);
        const known =
          data.servers.some((entry) => entry.value.serverId === id) || id in POLICY_FIXTURES;
        if (!known) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const types = approvedTypesOf(id, store.state.policiesApproved);
        const fixture = POLICY_FIXTURES[id];
        const namespace = types?.[0]?.type.split('::')[0];
        const policies: PendingPolicies['approvedPolicies'] =
          types === null
            ? null
            : fixture && store.state.policiesApproved.includes(id)
              ? fixture.pending
              : (fixture?.approved ?? {
                  namespace: namespace ?? 'Notes',
                  schema: `namespace ${namespace ?? 'Notes'} {}`,
                  files: [],
                });
        return json(
          {
            approvedHash:
              types === null
                ? null
                : 'sha256:0f3a9c5b7d1e4a6c8b0d2f4e6a8c0b1d3f5a7c9e1b3d5f7a9c0e2b4d6f8a1c3e',
            approvedPolicies: policies,
            approvedResourceTypes: types,
          },
          200,
        );
      },
    ),
    http.get(
      at('/api/v1/admin/registry/servers/:serverId/policies/pending'),
      ({ request, cookies, params }) => {
        const denied = guard(request, cookies, false);
        if (denied) {
          return denied;
        }
        const id = String(params['serverId']);
        const fixture = POLICY_FIXTURES[id];
        if (!store.state.policies || !fixture || store.state.policiesApproved.includes(id)) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const body: PendingPolicies = {
          approvedHash: fixture.approved
            ? 'sha256:0f3a9c5b7d1e4a6c8b0d2f4e6a8c0b1d3f5a7c9e1b3d5f7a9c0e2b4d6f8a1c3e'
            : null,
          approvedPolicies: fixture.approved,
          approvedResourceTypes: fixture.approvedTypes,
          pendingHash: fixture.hash,
          pendingPolicies: fixture.pending,
          pendingResourceTypes: fixture.pendingTypes,
          pendingVersion: fixture.version,
          source: fixture.source,
        };
        return json(body, 200);
      },
    ),
    http.post(
      at('/api/v1/admin/registry/servers/:serverId/policies/approve'),
      async ({ request, cookies, params }) => {
        const denied = guard(request, cookies, true);
        if (denied) {
          return denied;
        }
        const id = String(params['serverId']);
        const fixture = POLICY_FIXTURES[id];
        if (!store.state.policies || !fixture || store.state.policiesApproved.includes(id)) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const body = (await request.json().catch(() => null)) as { policiesHash?: string } | null;
        if (!body || typeof body.policiesHash !== 'string') {
          return ctx.failure('invalid_request', 400);
        }
        if (body.policiesHash !== fixture.hash) {
          return ctx.failure('hash_mismatch', 409);
        }
        const mfa = needsMfa('/admin');
        if (mfa) {
          return mfa;
        }
        store.update({ policiesApproved: [...store.state.policiesApproved, id] });
        // A declaration with a narrower scope pattern makes the mapping entries that no longer fit invalid (CC-237 A7);
        // the gateway deletes them in the same step (CC-252).
        const pattern = fixture.pendingTypes.find((type) => type.scopePattern)?.scopePattern;
        const type = fixture.pendingTypes.find((candidate) => candidate.scopePattern)?.type;
        const ignored =
          pattern && type
            ? data.mapping.value.flatMap((entry) =>
                entry.scopes
                  .filter(
                    (scope) =>
                      scope.startsWith(`${type}/`) &&
                      !new RegExp(pattern).test(scope.slice(type.length + 1)),
                  )
                  .map((scope) => ({ group: entry.group, scope, reason: 'invalid_scope' })),
              )
            : [];
        if (ignored.length) {
          const removed = new Set(ignored.map((entry) => `${entry.group} ${entry.scope}`));
          data.mapping.value = data.mapping.value
            .map((entry) => ({
              ...entry,
              scopes: entry.scopes.filter((scope) => !removed.has(`${entry.group} ${scope}`)),
            }))
            .filter((entry) => entry.scopes.length > 0);
          data.mapping.version += 1;
        }
        return json({ ignoredMappingEntries: ignored }, 200);
      },
    ),

    http.get(at('/api/v1/admin/systems'), ({ request, cookies }) => {
      const denied = guard(request, cookies, false);
      return (
        denied ??
        json(
          data.systems.map((entry) => entry.value),
          200,
        )
      );
    }),
    http.get(at('/api/v1/admin/systems/:system'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, false);
      const entry = systemOf(String(params['system']));
      return (
        denied ??
        (entry ? json(entry.value, 200, entry.version) : ctx.failure('not_found_or_denied', 404))
      );
    }),
    http.put(at('/api/v1/admin/systems/:system'), async ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const id = String(params['system']);
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body || typeof body['baseUrl'] !== 'string') {
        return ctx.failure('invalid_request', 400);
      }
      if (RESERVED_SYSTEMS.includes(id)) {
        return reject('system_rejected', 'system_reserved', `${id} is reserved`);
      }
      const existing = systemOf(id);
      if (existing) {
        const missing = precondition(request, existing.version);
        if (missing) {
          return missing;
        }
      } else if (request.headers.get('If-None-Match') !== '*') {
        return ctx.failure('precondition_required', 428);
      }
      const request_ = body as unknown as {
        displayName?: string;
        baseUrl: string;
        whoami?: { path: string; usernameField: string };
        adapter: string;
        product?: string;
        supportedTypes: string[];
        defaultType: string;
        oauth?: {
          clientId: string;
          clientSecret?: string;
          authorizeUrl?: string;
          tokenUrl?: string;
          scopes?: string[];
        };
        revokeUrl?: string;
      };
      if (
        request_.displayName !== undefined &&
        (typeof request_.displayName !== 'string' || !DISPLAY_NAME.test(request_.displayName))
      ) {
        return ctx.failure('invalid_request', 400);
      }
      if (request_.whoami !== undefined && request_.adapter !== 'generic-rest') {
        return ctx.failure('invalid_request', 400);
      }
      if (request_.adapter === 'generic-rest') {
        const types = request_.supportedTypes;
        // A generic-rest system takes user-secret or service-account, never both and never OAuth (CC-247).
        if (
          types.includes('user-oauth') ||
          types.includes('token-exchange') ||
          types.length !== 1
        ) {
          return reject(
            'system_rejected',
            'credential_type_not_supported_by_adapter',
            'generic-rest takes user-secret or service-account',
          );
        }
      }
      if (request_.adapter === 'atlassian-dc' && !request_.product) {
        return reject('system_rejected', 'product_required', 'atlassian-dc needs product');
      }
      if (!request_.supportedTypes.includes(request_.defaultType)) {
        return reject(
          'system_rejected',
          'default_type_not_supported',
          'defaultType must be one of supportedTypes',
        );
      }
      const needsOauth = request_.supportedTypes.some(
        (type) => type === 'user-oauth' || type === 'token-exchange',
      );
      if (needsOauth && !request_.oauth) {
        return reject('system_rejected', 'oauth_required', 'oauth is required');
      }
      const before = existing?.value;
      const moved =
        !before ||
        before.baseUrl !== request_.baseUrl ||
        (before.revokeUrl ?? '') !== (request_.revokeUrl ?? '') ||
        (before.oauth?.clientId ?? '') !== (request_.oauth?.clientId ?? '') ||
        (before.oauth?.authorizeUrl ?? '') !== (request_.oauth?.authorizeUrl ?? '') ||
        (before.oauth?.tokenUrl ?? '') !== (request_.oauth?.tokenUrl ?? '');
      if (needsOauth && moved && !request_.oauth?.clientSecret) {
        return reject('system_rejected', 'client_secret_required', 'enter the client secret again');
      }
      const mfa = needsMfa('/admin/systems');
      if (mfa) {
        return mfa;
      }
      const { clientSecret, ...oauth } = request_.oauth ?? { clientId: '' };
      const takesKey = (body['supportedTypes'] as string[] | undefined)?.includes(
        'service-account',
      );
      const value = {
        ...(body as object),
        system: id,
        displayName: request_.displayName ?? id,
        ...(takesKey
          ? { serviceAccountKey: before?.serviceAccountKey ?? { state: 'missing' } }
          : {}),
        ...(request_.oauth
          ? {
              oauth: {
                ...oauth,
                clientSecretSet:
                  clientSecret !== undefined || before?.oauth?.clientSecretSet === true,
              },
            }
          : {}),
      } as SystemAdminView;
      if (existing) {
        existing.value = value;
        existing.version += 1;
        if (before && moved) {
          // The broker deletes the connections of the users of a system whose addresses changed: needs_reconnect (CC-238).
          const type = value.supportedTypes.includes('user-oauth') ? 'user-oauth' : 'user-secret';
          const connection = store.state.connections[id] ?? {
            type,
            status: 'connected',
            expiresAt: null,
          };
          store.update({
            connections: {
              ...store.state.connections,
              [id]: { ...connection, status: 'needs_reconnect' },
            },
          });
        }
      } else {
        data.systems.push({ value, version: 1 });
      }
      commit();
      return json(value, 200, (existing ?? systemOf(id))!.version);
    }),
    http.get(
      at('/api/v1/admin/systems/:system/service-account-key'),
      ({ request, cookies, params }) => {
        const denied = guard(request, cookies, false);
        const id = String(params['system']);
        const entry = systemOf(id);
        if (denied) {
          return denied;
        }
        if (!entry) {
          return ctx.failure('not_found_or_denied', 404);
        }
        return json(data.keys[id] ?? { system: id, set: false }, 200);
      },
    ),
    http.put(
      at('/api/v1/admin/systems/:system/service-account-key'),
      async ({ request, cookies, params }) => {
        const denied = guard(request, cookies, true);
        if (denied) {
          return denied;
        }
        const id = String(params['system']);
        const entry = systemOf(id);
        const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
        const fields = body ? Object.keys(body) : [];
        const single = body !== null && typeof body['value'] === 'string';
        const pair =
          body !== null &&
          typeof body['username'] === 'string' &&
          typeof body['password'] === 'string';
        const text = (field: string): string => String(body?.[field] ?? '');
        if (
          !body ||
          fields.some((field) => !['value', 'username', 'password', 'expiresAt'].includes(field)) ||
          single === pair ||
          (single && fields.some((field) => field === 'username' || field === 'password')) ||
          (single && !/^[\x21-\x7e]{1,4096}$/.test(text('value'))) ||
          (pair &&
            (text('username').includes(':') ||
              text('username') === '' ||
              text('password') === '')) ||
          (body['expiresAt'] !== undefined && !/Z$/.test(text('expiresAt')))
        ) {
          return ctx.failure('invalid_request', 400);
        }
        if (!entry) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const mfa = needsMfa('/admin/systems');
        if (mfa) {
          return mfa;
        }
        const system = entry.value;
        const rejectKey = (reason: string): Response =>
          HttpResponse.json(
            { error: 'service_account_key_rejected', reason, message: reason.replaceAll('_', ' ') },
            { status: 422, headers: baseHeaders },
          );
        if (!system.supportedTypes.includes('service-account')) {
          return rejectKey('system_not_service_account');
        }
        if (pair && system.secretScheme !== 'Basic') {
          return rejectKey('basic_scheme_required');
        }
        if (single && system.secretScheme === 'Basic' && !isBasicCredential(text('value'))) {
          return rejectKey('value_not_basic_credential');
        }
        const expiresAt = body['expiresAt'] === undefined ? undefined : text('expiresAt');
        if (expiresAt !== undefined && Date.parse(expiresAt) <= Date.now()) {
          return rejectKey('expires_at_in_past');
        }
        const status: ServiceAccountKeyStatus = {
          system: id,
          set: true,
          kvVersion: (data.keys[id]?.kvVersion ?? 0) + 1,
          ...(expiresAt ? { expiresAt, expired: false } : {}),
          updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
          updatedBy: 'mock.admin',
        };
        data.keys[id] = status;
        system.serviceAccountKey = {
          state: 'set',
          ...(expiresAt ? { expiresAt, expired: false } : {}),
        };
        commit();
        return json(status, 200);
      },
    ),
    http.delete(
      at('/api/v1/admin/systems/:system/service-account-key'),
      ({ request, cookies, params }) => {
        const denied = guard(request, cookies, true);
        if (denied) {
          return denied;
        }
        const id = String(params['system']);
        const entry = systemOf(id);
        if (!entry) {
          return ctx.failure('not_found_or_denied', 404);
        }
        const mfa = needsMfa('/admin/systems');
        if (mfa) {
          return mfa;
        }
        delete data.keys[id];
        if (entry.value.serviceAccountKey) {
          entry.value.serviceAccountKey = { state: 'missing' };
        }
        commit();
        return new HttpResponse(null, { status: 204, headers: baseHeaders });
      },
    ),
    http.delete(at('/api/v1/admin/systems/:system'), ({ request, cookies, params }) => {
      const denied = guard(request, cookies, true);
      if (denied) {
        return denied;
      }
      const id = String(params['system']);
      const entry = systemOf(id);
      if (!entry) {
        return new HttpResponse(null, { status: 204, headers: baseHeaders });
      }
      const missing = precondition(request, entry.version);
      if (missing) {
        return missing;
      }
      const mfa = needsMfa('/admin/systems');
      if (mfa) {
        return mfa;
      }
      data.systems = data.systems.filter((candidate) => candidate !== entry);
      delete data.keys[id];
      commit();
      return new HttpResponse(null, { status: 204, headers: baseHeaders });
    }),
  ];
}
