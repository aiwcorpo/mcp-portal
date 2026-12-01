import { ForeignServerAddRequest } from '../../api/generated';
import { RESERVED_SYSTEMS, SYSTEM_ID, isHttpUrl, splitList } from './admin-validation';

/** How the gateway authenticates to the foreign server; the empty choice is "not chosen yet", never a default. */
export type ForeignMode = 'none' | 'user-secret' | 'service-account' | 'token-exchange';

export interface ForeignForm {
  system: string;
  foreignUrl: string;
  allowPlainHttp: boolean;
  mode: ForeignMode | '';
  headerName: string;
  headerTemplate: string;
  noneAcknowledged: boolean;
  noneAgentsAllowed: boolean;
  /** True publishes every tool the connector can bound; false publishes only the names of `include`. */
  allTools: boolean;
  /** Foreign names of the tools to publish, one per line. */
  include: string;
  stripPrefix: string;
}

export const EMPTY_FOREIGN_FORM: ForeignForm = {
  system: '',
  foreignUrl: '',
  allowPlainHttp: false,
  mode: '',
  headerName: 'Authorization',
  headerTemplate: 'Bearer {credential}',
  noneAcknowledged: false,
  noneAgentsAllowed: false,
  allTools: true,
  include: '',
  stripPrefix: '',
};

export const FOREIGN_MODES: readonly ForeignMode[] = [
  'user-secret',
  'service-account',
  'token-exchange',
  'none',
];

/** The draft of a step-up round trip comes from storage, so only known keys of the right type are taken from it. */
export function restoreForeignForm(draft: unknown): ForeignForm | null {
  if (!draft || typeof draft !== 'object') {
    return null;
  }
  const stored = draft as Record<string, unknown>;
  if (typeof stored['foreignUrl'] !== 'string') {
    return null;
  }
  const text = (key: keyof ForeignForm): string =>
    typeof stored[key] === 'string' ? (stored[key] as string) : (EMPTY_FOREIGN_FORM[key] as string);
  const flag = (key: keyof ForeignForm): boolean =>
    typeof stored[key] === 'boolean'
      ? (stored[key] as boolean)
      : (EMPTY_FOREIGN_FORM[key] as boolean);
  const mode = stored['mode'];
  return {
    system: text('system'),
    foreignUrl: text('foreignUrl'),
    allowPlainHttp: flag('allowPlainHttp'),
    mode: FOREIGN_MODES.includes(mode as ForeignMode) ? (mode as ForeignMode) : '',
    headerName: text('headerName'),
    headerTemplate: text('headerTemplate'),
    noneAcknowledged: flag('noneAcknowledged'),
    noneAgentsAllowed: flag('noneAgentsAllowed'),
    allTools: flag('allTools'),
    include: text('include'),
    stripPrefix: text('stripPrefix'),
  };
}

/** Written as values because a brace in the text of a message cannot be translated. */
const TEMPLATE_CREDENTIAL = '{credential}';
const TEMPLATE_SCHEME = '{scheme}';

/** Names the connector may send next to Authorization and the X- names (header-name rule of the contracts). */
const FOREIGN_EXTRA_HEADERS = ['api-key', 'private-token'];
const RESERVED_HEADERS = [
  'host',
  'content-type',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'upgrade',
  'expect',
  'te',
  'trailer',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'proxy-authenticate',
  'cookie',
  'set-cookie',
  'accept',
  'accept-encoding',
  'cache-control',
  'pragma',
  'user-agent',
  'referer',
  'origin',
  'via',
  'forwarded',
  'mcp-session-id',
  'mcp-protocol-version',
  'mcp-name',
  'last-event-id',
  'x-request-id',
  'x-real-ip',
  'true-client-ip',
  'x-rewrite-url',
  'x-http-method-override',
];
const RESERVED_HEADER_PREFIXES = ['x-mcp-', 'x-forwarded-', 'x-original-'];
const HEADER_SYNTAX = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const X_HEADER = /^x-[a-z0-9-]{1,62}$/;
const STRIP_PREFIX = /^[A-Za-z0-9_-]{0,32}$/;

export function headerNameAllowed(name: string): boolean {
  if (!HEADER_SYNTAX.test(name)) {
    return false;
  }
  const lower = name.toLowerCase();
  if (lower === 'authorization') {
    return true;
  }
  if (
    RESERVED_HEADERS.includes(lower) ||
    RESERVED_HEADER_PREFIXES.some((prefix) => lower.startsWith(prefix))
  ) {
    return false;
  }
  return X_HEADER.test(lower) || FOREIGN_EXTRA_HEADERS.includes(lower);
}

/** Exactly one `{credential}`, at most one `{scheme}`, no other braces, visible ASCII, 1 to 256 characters. */
export function headerTemplateValid(template: string): boolean {
  if (!/^[ -~]{1,256}$/.test(template)) {
    return false;
  }
  const rest = template.replace('{credential}', '');
  if (rest.includes('{credential}')) {
    return false;
  }
  if (rest === template) {
    return false;
  }
  const withoutScheme = rest.replace('{scheme}', '');
  return !withoutScheme.includes('{scheme}') && !/[{}]/.test(withoutScheme);
}

export function carriesCredential(mode: ForeignMode | ''): boolean {
  return mode !== '' && mode !== 'none';
}

/** The address of the foreign server: no query and no fragment, which the contract forbids next to user info. */
export function foreignUrlValid(value: string): boolean {
  if (!isHttpUrl(value)) {
    return false;
  }
  const url = new URL(value);
  return url.search === '' && url.hash === '' && !value.includes('?') && !value.includes('#');
}

export function plainHttpUrl(value: string): boolean {
  return value.trim().toLowerCase().startsWith('http://');
}

export type ForeignErrorKey =
  | 'system'
  | 'foreignUrl'
  | 'plain'
  | 'mode'
  | 'headerName'
  | 'headerTemplate'
  | 'acknowledge'
  | 'include'
  | 'stripPrefix';

/** What is wrong with the form, by field. The gateway checks everything again; this only spares the round trip. */
export function foreignErrors(form: ForeignForm): Partial<Record<ForeignErrorKey, string>> {
  const found: Partial<Record<ForeignErrorKey, string>> = {};
  const system = form.system.trim();
  if (RESERVED_SYSTEMS.includes(system)) {
    found.system = $localize`:@@foreignAdd.errSystemReserved:This identifier is reserved for a component of the platform. Choose another one.`;
  } else if (!SYSTEM_ID.test(system)) {
    found.system = $localize`:@@foreignAdd.errSystem:Enter a system identifier: lower-case letters and digits, starting with a letter, 2 to 31 characters (for example wiki).`;
  }
  const url = form.foreignUrl.trim();
  if (!foreignUrlValid(url)) {
    found.foreignUrl = $localize`:@@foreignAdd.errUrl:Enter the address of the MCP endpoint: https:// or http://, a host, no user name, no query and no fragment, at most 255 characters.`;
  } else if (plainHttpUrl(url) && !form.allowPlainHttp) {
    found.plain = $localize`:@@foreignAdd.errPlain:An http address needs the "Allow plain HTTP" option.`;
  }
  if (form.mode === '') {
    found.mode = $localize`:@@foreignAdd.errMode:Choose how the gateway authenticates to this server.`;
  } else if (form.mode === 'none') {
    if (!form.noneAcknowledged) {
      found.acknowledge = $localize`:@@foreignAdd.errAcknowledge:Confirm that you know that only network isolation protects this server.`;
    }
  } else {
    if (!headerNameAllowed(form.headerName.trim())) {
      found.headerName = $localize`:@@foreignAdd.errHeaderName:Use Authorization, Api-Key, Private-Token or a name that starts with X- and is not reserved.`;
    }
    if (!headerTemplateValid(form.headerTemplate)) {
      found.headerTemplate = $localize`:@@foreignAdd.errHeaderTemplate:The template needs exactly one ${TEMPLATE_CREDENTIAL}:credential: and at most one ${TEMPLATE_SCHEME}:scheme:, printable ASCII only, up to 256 characters.`;
    }
  }
  if (!form.allTools) {
    const names = splitList(form.include);
    if (names.length === 0) {
      found.include = $localize`:@@foreignAdd.errIncludeEmpty:List at least one tool, or publish all tools. An empty list would publish nothing.`;
    } else if (names.length > 200 || names.some((name) => name.length > 128)) {
      found.include = $localize`:@@foreignAdd.errIncludeSize:At most 200 names, each up to 128 characters.`;
    } else if (new Set(names).size !== names.length) {
      found.include = $localize`:@@foreignAdd.errIncludeUnique:Each tool can be listed once.`;
    }
  }
  if (!STRIP_PREFIX.test(form.stripPrefix.trim())) {
    found.stripPrefix = $localize`:@@foreignAdd.errPrefix:Up to 32 letters, digits, hyphens and underscores.`;
  }
  return found;
}

/** The body of `createAdminForeignServer`: only what the administrator decided, so the gateway's defaults stay its own. */
export function foreignBody(form: ForeignForm): ForeignServerAddRequest {
  const mode = form.mode;
  if (mode === '') {
    throw new Error('the authentication mode is not chosen');
  }
  const include = splitList(form.include);
  const stripPrefix = form.stripPrefix.trim();
  const tools = {
    ...(form.allTools ? {} : { include }),
    ...(stripPrefix !== '' ? { stripPrefix } : {}),
  };
  return {
    system: form.system.trim(),
    foreignUrl: form.foreignUrl.trim(),
    ...(form.allowPlainHttp ? { allowPlainHttp: true } : {}),
    auth:
      mode === 'none'
        ? {
            mode,
            noneAcknowledged: form.noneAcknowledged,
            ...(form.noneAgentsAllowed ? { noneAgentsAllowed: true } : {}),
          }
        : { mode, header: { name: form.headerName.trim(), template: form.headerTemplate } },
    ...(Object.keys(tools).length > 0 ? { tools } : {}),
  };
}

export function modeLabel(mode: ForeignMode): string {
  switch (mode) {
    case 'user-secret':
      return $localize`:@@foreignMode.userSecret:The user's own secret (each user stores a token for this system)`;
    case 'service-account':
      return $localize`:@@foreignMode.serviceAccount:A service account (one credential for everyone)`;
    case 'token-exchange':
      return $localize`:@@foreignMode.tokenExchange:Token exchange (the broker exchanges the user's token)`;
    case 'none':
      return $localize`:@@foreignMode.none:No authentication`;
  }
}

/** Short form for the detail view and the list. */
export function modeName(mode: string): string {
  switch (mode) {
    case 'user-secret':
      return $localize`:@@foreignModeName.userSecret:User secret`;
    case 'service-account':
      return $localize`:@@foreignModeName.serviceAccount:Service account`;
    case 'token-exchange':
      return $localize`:@@foreignModeName.tokenExchange:Token exchange`;
    case 'none':
      return $localize`:@@foreignModeName.none:None`;
    default:
      return mode;
  }
}

export function modeWarning(mode: ForeignMode | ''): string | null {
  switch (mode) {
    case 'service-account':
      return $localize`:@@foreignWarn.serviceAccount:One account serves everyone who passes the policies, and the foreign server cannot tell the users apart: its own audit log shows only the account.`;
    case 'user-secret':
      return $localize`:@@foreignWarn.userSecret:Each user connects a secret of their own in the portal before the first call. The connector puts it into the header you name below.`;
    case 'token-exchange':
      return $localize`:@@foreignWarn.tokenExchange:The broker exchanges the token of the user for a token of the foreign server. The system has to be set up for it in the broker.`;
    default:
      return null;
  }
}

export const NONE_WARNING = (): string =>
  $localize`:@@foreignWarn.none:Without authentication nothing proves to the foreign server who calls it. Only network isolation protects it: anyone who can reach its address from the connector's network is served. Use this mode only for a server that is reachable from the connector alone.`;

export const PLAIN_WITH_CREDENTIAL = (): string =>
  $localize`:@@foreignWarn.plainCredential:With plain HTTP the credential in the header travels in clear text. Use it only inside a network that you trust completely.`;
