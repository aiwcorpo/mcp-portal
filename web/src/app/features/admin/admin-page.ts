import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { Router } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom } from 'rxjs';
import {
  AdminService,
  AlwaysConfirmList,
  ApprovePoliciesResult,
  KillSwitch,
  RegistryServer,
  RegistryTool,
  Risk,
  ServerConfig,
} from '../../api/generated';
import { AdminStepUp } from '../../core/admin-step-up';
import { toApiFailure } from '../../core/api-error';
import { stepUpUrlFor } from '../../core/auth-urls';
import { BrowserNavigation } from '../../core/browser-navigation';
import { failureMessage } from '../../core/error-messages';
import { NotificationService } from '../../core/notification.service';
import { LOADING, LoadState } from '../../core/load-state';
import { SessionService } from '../../core/session.service';
import { BATCH_MAX_ITEMS, HASH, ResumeIntentStore, ResumeOf } from '../../core/resume-intent';
import { ConfirmDialog, ConfirmDialogData } from '../../shared/confirm-dialog';
import { Tone, riskLabel, riskOrUnclassified } from '../../shared/labels';
import { LoadError } from '../../shared/load-error';
import { Loading } from '../../shared/loading';
import { StateLine } from '../../shared/state-line';
import { neutraliseText } from '../../shared/untrusted-text';
import { SafeTextPipe } from '../../shared/safe-text.pipe';
import { AdminNav } from './admin-nav';
import { ADMIN_PATH } from './admin-path';
import { Classification } from './classification';
import { ConnectionApproval, ConnectionApprovalIntent } from './connection-approval';
import { AdminSystemNames } from './system-names';
import { PolicyApprovalIntent, PolicyDiffView } from './policy-diff-view';
import { ToolDiff } from './tool-diff';
import {
  BatchExclusion,
  BatchItem,
  BatchServer,
  approveSequentially,
  batchClassification,
  batchExclusion,
} from './batch-approval';

/**
 * A classification of a foreign tool needs a fresh MFA at the gateway for 300 s. A run that starts with less than this left
 * asks for the confirmation first, so that the calls of one batch do not run out of the window half way.
 */
const FRESH_MARGIN_MS = 120_000;
const NO_HINTS: ReadonlyMap<string, KnownHint> = new Map();

/** The hint read from the pending definition of a tool whose list entry has none (a gateway older than the list hint). */
interface KnownHint {
  hash: string;
  risk: Risk;
}
const HINT_READS_AT_ONCE = 6;

interface ToolRow {
  tool: RegistryTool;
  key: string;
  /** Gateway-prefixed name, the one the catalog and the agents see. */
  name: string;
  title: string;
  pending: boolean;
  state: string;
  tone: Tone;
  /** The hash the list showed; a batch sends it, so a definition that changed after the list was read is refused. */
  hash: string;
  readOnly: boolean;
  /** Pending and not excluded from a batch. */
  selectable: boolean;
  /** What a batch sends as the classification of a tool of a foreign server: its hint and the action that fits it. */
  classification: Classification | null;
  /** One line that tells which hint the tool gets in a batch. */
  hintText: string | null;
  /** One line under the tool when it cannot be selected. */
  exclusionText: string | null;
  selectLabel: string;
  /** An approved tool whose risk is UPDATE or DESTRUCTIVE: the only kind that can be marked to always need a code. */
  markable: boolean;
  marked: boolean;
  markLabel: string;
}

/** One mark of the list under the registry: the tool may be gone from it, and the mark can still be removed. */
interface MarkRow {
  key: string;
  serverId: string;
  tool: string;
  name: string;
  registered: boolean;
}

/** The removal of a mark that waits for the fresh MFA, kept as an admin draft of this page. */
interface MarkRemovalIntent {
  op: 'remove-mark';
  serverId: string;
  tool: string;
}

interface ServerRow {
  server: RegistryServer;
  name: string;
  /** The server is of kind foreign, as the list of servers says. */
  foreign: boolean;
  /** A batch of this server applies the hints of its tools as their classification. */
  byHint: boolean;
  pendingCount: number;
  /** The policies and resource types of the server wait for approval; its tools are blocked until then. */
  policiesPending: boolean;
  changes: string;
  state: string;
  tone: Tone;
  tools: ToolRow[];
}

/** Batch in progress: the server it runs for and how many of its calls are done. */
interface BatchProgress {
  serverId: string;
  done: number;
  total: number;
}

interface RowFailure {
  text: string;
  /** A definition that changed meanwhile is a call to look again, not an error of the call. */
  tone: 'warning' | 'error';
}

const EXCLUSION_TEXTS: Record<BatchExclusion, () => string> = {
  'risk-lowered': () =>
    $localize`:@@admin.batchExcludedLowering:Lowers the risk: review and approve it on its own.`,
  'needs-classification': () =>
    $localize`:@@admin.batchExcludedClassify:Needs a classification: approve it on its own.`,
  'hint-unknown': () =>
    $localize`:@@admin.batchExcludedHint:The risk hint is not loaded: approve it on its own.`,
};

function changedAfterPick(): string {
  return $localize`:@@admin.batchChanged:The definition changed after you picked it, nothing was approved. Open the differences and review it again.`;
}

function loweredByBatch(): string {
  return $localize`:@@admin.batchRiskLowered:The gateway holds a higher risk for this tool than its hint, so the hint was refused as a lowering. Approve it on its own and choose that risk.`;
}

function changesText(created: number, changed: number): string {
  if (!created && !changed) {
    return '';
  }
  const parts: string[] = [];
  if (created) {
    parts.push($localize`:@@admin.newCount:new: ${created}:count:`);
  }
  if (changed) {
    parts.push($localize`:@@admin.changedCount:changed: ${changed}:count:`);
  }
  return parts.join(', ');
}

function toolRow(
  server: RegistryServer,
  tool: RegistryTool,
  switchedOff: boolean,
  foreign: boolean,
  known: KnownHint | undefined,
): ToolRow {
  const pending = tool.status === 'pending_approval';
  const risk = riskOrUnclassified(tool.risk);
  // The gateway flags riskLowered only for a real lowering, also on a foreign server, so the flag is taken as it is.
  const byHint = foreign && tool.source === 'adapter';
  const lowered = tool.riskLowered === true;
  const hint = tool.riskHint ?? (known?.hash === tool.definitionHash ? known.risk : null);
  const context: BatchServer = { foreign, hint };
  const waiting = !pending
    ? $localize`:@@admin.toolApproved:Approved · ${risk}:risk:`
    : lowered
      ? $localize`:@@admin.toolRiskLowered:Risk lowering · ${risk}:risk:`
      : tool.change === 'new'
        ? $localize`:@@admin.toolNew:New · ${risk}:risk:`
        : $localize`:@@admin.toolChanged:Changed · ${risk}:risk:`;
  // An emergency switch (CC-194) is the stronger fact: nothing else matters while the tool is off.
  const state = switchedOff
    ? $localize`:@@admin.toolSwitchedOff:Switched off · ${risk}:risk:`
    : waiting;
  const name = neutraliseText(`${server.system}__${tool.name}`).text;
  const exclusion = pending ? batchExclusion(tool, context) : null;
  const classification = pending && exclusion === null ? batchClassification(tool, context) : null;
  return {
    tool,
    key: `${server.serverId}/${tool.name}`,
    name,
    title: neutraliseText(tool.definition.title).text,
    pending,
    state,
    tone: switchedOff || lowered ? 'error' : pending ? 'warn' : 'neutral',
    hash: tool.definitionHash,
    readOnly: (tool.risk ?? (byHint ? hint : null)) === 'READ_ONLY',
    selectable: pending && exclusion === null,
    classification,
    hintText: classification
      ? $localize`:@@admin.batchHint:Hint applied in a batch: ${riskLabel(classification.risk)}:risk:`
      : null,
    exclusionText: exclusion ? EXCLUSION_TEXTS[exclusion]() : null,
    selectLabel: $localize`:@@admin.batchSelectTool:Select ${name}:tool: for approval`,
    markable: !pending && (tool.risk === 'UPDATE' || tool.risk === 'DESTRUCTIVE'),
    marked: tool.alwaysConfirm === true,
    markLabel: $localize`:@@admin.markLabel:Always require a code (${name}:tool:)`,
  };
}

/**
 * "Administracja" (mockup 07): the registry as the gateway holds it. A new or changed tool is not given to
 * agents until it is approved here; the view only reads and approves, there is no "Reject" (CC-097).
 */
@Component({
  selector: 'app-admin-page',
  imports: [
    SafeTextPipe,
    MatButtonModule,
    AdminNav,
    ConnectionApproval,
    LoadError,
    Loading,
    StateLine,
    PolicyDiffView,
    ToolDiff,
  ],
  templateUrl: './admin-page.html',
  styleUrl: './admin-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AdminPage implements OnInit {
  private readonly router = inject(Router);
  private readonly notifications = inject(NotificationService);
  private readonly dialog = inject(MatDialog);
  /** `mfa=ok` in the URL after the IdP returned from the fresh MFA that lowering a risk needs. */
  readonly mfa = input<string | undefined>();
  protected readonly mfaReturned = signal(false);
  /** The approval confirmed before the MFA; its diff opens by itself and the approval is carried out there. */
  protected readonly resumeApproval = signal<ResumeOf<'approve-tool'> | null>(null);
  protected readonly resumedFromMfa = signal(false);
  private readonly resumeStore = inject(ResumeIntentStore);
  private readonly systemNames = inject(AdminSystemNames);
  private readonly navigation = inject(BrowserNavigation);
  private readonly session = inject(SessionService);
  private readonly stepUp = inject(AdminStepUp);

  private readonly adminApi = inject(AdminService);

  protected readonly showLabel = $localize`:@@admin.showTools:Show tools`;
  protected readonly hideLabel = $localize`:@@admin.hideTools:Hide tools`;
  protected readonly registry = signal<LoadState<RegistryServer[]>>(LOADING);
  /** The emergency switches that are on; a failed read leaves the list empty, the registry is shown anyway. */
  protected readonly switches = signal<readonly KillSwitch[]>([]);
  /** The tools marked to always need a code, including ones that left the registry. */
  protected readonly marks = signal<AlwaysConfirmList['marks']>([]);
  protected readonly markBusy = signal<ReadonlySet<string>>(new Set());
  protected readonly opened = signal<ReadonlySet<string>>(new Set());
  protected readonly closedByUser = signal<ReadonlySet<string>>(new Set());
  protected readonly diffOpen = signal<ReadonlySet<string>>(new Set());
  protected readonly policiesOpen = signal<ReadonlySet<string>>(new Set());
  /** The policy approval confirmed before the MFA; carried out by the diff of that server when its hash is unchanged. */
  protected readonly resumePolicies = signal<PolicyApprovalIntent | null>(null);
  /** Servers of C5: the pending connections come from here, the tools and policies from the registry. */
  protected readonly servers = signal<readonly ServerConfig[]>([]);
  /** The connection approval started before the MFA; carried out by the card of that server. */
  protected readonly resumeConnection = signal<ConnectionApprovalIntent | null>(null);
  /** Tools picked for a batch, by `<serverId>/<tool>`, with the hash of the list they were picked from. */
  protected readonly selection = signal<ReadonlyMap<string, string>>(new Map());
  protected readonly batch = signal<BatchProgress | null>(null);
  /** Why a tool of the last batch was not approved, shown in its row until it is picked again. */
  protected readonly batchFailures = signal<ReadonlyMap<string, RowFailure>>(new Map());
  /** Hints read one by one for pending tools whose list entry has none, by `<serverId>/<tool>`. */
  private readonly hints = signal<ReadonlyMap<string, KnownHint>>(NO_HINTS);
  private readonly hintReads = new Set<string>();
  private readonly initialLoad: Promise<void>;
  private hintsDone: Promise<void> = Promise.resolve();
  /** False when the last read of the servers failed: the kind of every server is then unknown. */
  private serversRead = true;
  protected readonly ignoredEntries = signal<ApprovePoliciesResult['ignoredMappingEntries']>([]);

  protected readonly rows = computed<ServerRow[]>(() => {
    const state = this.registry();
    if (state.status !== 'ready') {
      return [];
    }
    const switches = this.switches();
    const hints = this.hints();
    const foreignIds = new Set(
      this.servers()
        .filter((entry) => entry.kind === 'foreign')
        .map((entry) => entry.serverId),
    );
    return state.value.map((server) => {
      const serverOff = switches.some(
        (entry) => entry.serverId === server.serverId && entry.scope === 'server',
      );
      const tools = server.tools.map((tool) =>
        toolRow(
          server,
          tool,
          serverOff ||
            switches.some(
              (entry) =>
                entry.serverId === server.serverId &&
                entry.scope === 'tool' &&
                entry.tool === tool.name,
            ),
          foreignIds.has(server.serverId),
          hints.get(`${server.serverId}/${tool.name}`),
        ),
      );
      const pendingTools = server.tools.filter((tool) => tool.status === 'pending_approval');
      const created = pendingTools.filter((tool) => tool.change === 'new').length;
      const enabled = server.enabled !== false;
      const policiesPending = server.policiesStatus === 'pending_approval';
      return {
        server,
        name: this.systemNames.name(server.system),
        foreign: foreignIds.has(server.serverId),
        byHint: tools.some((tool) => tool.classification !== null),
        pendingCount: pendingTools.length,
        policiesPending,
        changes: changesText(created, pendingTools.length - created),
        state: serverOff
          ? $localize`:@@admin.serverSwitchedOff:Switched off`
          : !enabled
            ? $localize`:@@admin.serverDisabled:Disabled`
            : pendingTools.length || policiesPending
              ? $localize`:@@admin.serverPending:Pending approval`
              : $localize`:@@admin.serverActive:Active`,
        tone:
          serverOff || !enabled ? 'error' : pendingTools.length || policiesPending ? 'warn' : 'ok',
        tools,
      };
    });
  });
  protected readonly markRows = computed<MarkRow[]>(() =>
    this.marks().map((mark) => ({
      key: `${mark.serverId}/${mark.tool}`,
      serverId: mark.serverId,
      tool: mark.tool,
      name: neutraliseText(`${mark.serverId.replace(/^mcp-/, '')}__${mark.tool}`).text,
      registered: mark.registered !== false,
    })),
  );
  protected readonly pendingConnections = computed(() =>
    this.servers()
      .filter((server) => server.pendingConnection !== null)
      .map((server) => ({ server, name: this.systemNames.name(server.system) })),
  );
  protected readonly totalPending = computed(() =>
    this.rows().reduce((sum, row) => sum + row.pendingCount, 0),
  );
  protected readonly policiesPendingTotal = computed(
    () => this.rows().filter((row) => row.policiesPending).length,
  );

  constructor() {
    void this.systemNames.load();
    this.initialLoad = this.load();
  }

  ngOnInit(): void {
    if (this.mfa() === 'ok') {
      this.mfaReturned.set(true);
      const kept = this.resumeStore.takeAny(this.session.username());
      const intent = kept?.kind === 'approve-tool' ? kept : null;
      if (intent) {
        this.resumeApproval.set(intent);
        this.resumedFromMfa.set(true);
        this.diffOpen.update((set) => addTo(set, `${intent.serverId}/${intent.tool}`));
        this.opened.update((set) => addTo(set, intent.serverId));
      }
      const draft = this.draftOf(kept);
      if (draft?.op === 'approve-policies') {
        this.resumePolicies.set(draft);
        this.resumedFromMfa.set(true);
        this.policiesOpen.update((set) => addTo(set, draft.serverId));
      } else if (draft?.op === 'approve-connection') {
        this.resumeConnection.set(draft);
        this.resumedFromMfa.set(true);
      }
      const removal = this.markRemovalOf(kept);
      if (removal) {
        this.resumedFromMfa.set(true);
        void this.removeMark(removal.serverId, removal.tool, true);
      }
      if (kept?.kind === 'approve-batch') {
        this.resumedFromMfa.set(true);
        this.opened.update((set) => addTo(set, kept.serverId));
        void this.resumeBatch(kept);
      }
      this.notifications.success(
        this.resumedFromMfa()
          ? $localize`:@@admin.mfaResumed:Identity confirmed. Approving what you picked before the confirmation.`
          : $localize`:@@admin.mfaDone:Identity confirmed. Open the differences and approve again.`,
      );
      void this.router.navigate([], { queryParams: { mfa: null }, replaceUrl: true });
    } else {
      // A batch kept for an IdP round trip that was abandoned must not come back with a later ?mfa=ok.
      this.resumeStore.discard('approve-batch');
      this.resumeStore.discard('admin-draft');
    }
  }

  /**
   * The approval of policies or of a connection kept before the MFA: an `admin-draft` of this page with the server and
   * the hash or fingerprint it was about.
   */
  private draftOf(
    kept: ReturnType<ResumeIntentStore['takeAny']>,
  ): PolicyApprovalIntent | ConnectionApprovalIntent | null {
    if (kept?.kind !== 'admin-draft' || kept.page !== '/admin') {
      return null;
    }
    try {
      const parsed = JSON.parse(kept.draft) as PolicyApprovalIntent | ConnectionApprovalIntent;
      // Same shapes as the approval of a tool (resume-intent): the draft is read back from sessionStorage, so it is checked.
      if (
        typeof parsed.serverId !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(parsed.serverId)
      ) {
        return null;
      }
      if (parsed.op === 'approve-policies') {
        return typeof parsed.hash === 'string' && HASH.test(parsed.hash) ? parsed : null;
      }
      if (parsed.op === 'approve-connection') {
        const modes: readonly unknown[] = ['ca', 'pinned', 'plain'];
        return modes.includes(parsed.tlsMode) &&
          (parsed.fingerprint === null ||
            (typeof parsed.fingerprint === 'string' && HASH.test(parsed.fingerprint)))
          ? parsed
          : null;
      }
      return null;
    } catch {
      return null;
    }
  }

  private markRemovalOf(kept: ReturnType<ResumeIntentStore['takeAny']>): MarkRemovalIntent | null {
    if (kept?.kind !== 'admin-draft' || kept.page !== ADMIN_PATH) {
      return null;
    }
    try {
      const parsed = JSON.parse(kept.draft) as Partial<MarkRemovalIntent>;
      return parsed.op === 'remove-mark' &&
        typeof parsed.serverId === 'string' &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(parsed.serverId) &&
        typeof parsed.tool === 'string' &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(parsed.tool)
        ? { op: 'remove-mark', serverId: parsed.serverId, tool: parsed.tool }
        : null;
    } catch {
      return null;
    }
  }

  /** Setting the mark tightens and needs no second factor; removing it needs one. */
  protected async toggleMark(
    server: RegistryServer,
    tool: ToolRow,
    input: HTMLInputElement,
  ): Promise<void> {
    if (tool.marked) {
      await this.removeMark(server.serverId, tool.tool.name, false);
    } else {
      await this.setMark(server.serverId, tool.tool.name, tool.name);
    }
    // The box shows what the gateway holds: after a refusal or a step-up it goes back, after a change the list says so.
    input.checked = this.isMarked(server.serverId, tool.tool.name);
  }

  private isMarked(serverId: string, tool: string): boolean {
    const state = this.registry();
    return (
      state.status === 'ready' &&
      state.value
        .find((server) => server.serverId === serverId)
        ?.tools.find((candidate) => candidate.name === tool)?.alwaysConfirm === true
    );
  }

  protected removeListedMark(mark: MarkRow): Promise<void> {
    return this.removeMark(mark.serverId, mark.tool, false);
  }

  private markBusyFor(key: string, busy: boolean): void {
    this.markBusy.update((set) => (busy ? addTo(set, key) : removeFrom(set, key)));
  }

  private async setMark(serverId: string, tool: string, name: string): Promise<void> {
    const key = `${serverId}/${tool}`;
    if (this.markBusy().has(key)) {
      return;
    }
    this.markBusyFor(key, true);
    try {
      await firstValueFrom(this.adminApi.putAdminToolAlwaysConfirm(serverId, tool));
      this.notifications.success(
        $localize`:@@admin.markSet:${name}:tool: now always asks for a code.`,
      );
      await this.read();
    } catch (error) {
      this.notifications.failure(toApiFailure(error));
    } finally {
      this.markBusyFor(key, false);
    }
  }

  private async removeMark(serverId: string, tool: string, returned: boolean): Promise<void> {
    const key = `${serverId}/${tool}`;
    if (this.markBusy().has(key)) {
      return;
    }
    this.markBusyFor(key, true);
    try {
      await firstValueFrom(this.adminApi.deleteAdminToolAlwaysConfirm(serverId, tool));
      this.notifications.success(
        $localize`:@@admin.markRemoved:The tool no longer always asks for a code.`,
      );
      await this.read();
    } catch (error) {
      const failure = toApiFailure(error);
      const draft: MarkRemovalIntent = { op: 'remove-mark', serverId, tool };
      if (!this.stepUp.redirectIfRequired(failure, ADMIN_PATH, draft, returned)) {
        this.notifications.failure(failure);
        if (failure.status === 404) {
          await this.read();
        }
      }
    } finally {
      this.markBusyFor(key, false);
    }
  }

  protected togglePolicies(serverId: string): void {
    this.policiesOpen.update((set) =>
      set.has(serverId) ? removeFrom(set, serverId) : addTo(set, serverId),
    );
  }

  protected onConnectionResumeHandled(): void {
    this.resumeConnection.set(null);
    this.resumedFromMfa.set(false);
  }

  protected async onConnectionApproved(card: {
    server: ServerConfig;
    name: string;
  }): Promise<void> {
    this.mfaReturned.set(false);
    this.resumedFromMfa.set(false);
    const name = card.name;
    this.notifications.success(
      $localize`:@@admin.connectionApproved:Approved the connection of ${name}:server:. Its policies and tools still need approval.`,
    );
    await this.read();
  }

  protected onPoliciesResumeHandled(): void {
    this.resumePolicies.set(null);
    this.resumedFromMfa.set(false);
  }

  protected async onPoliciesApproved(row: ServerRow, result: ApprovePoliciesResult): Promise<void> {
    this.policiesOpen.update((set) => removeFrom(set, row.server.serverId));
    this.mfaReturned.set(false);
    this.resumedFromMfa.set(false);
    this.ignoredEntries.set(result.ignoredMappingEntries);
    const name = row.name;
    this.notifications.success(
      $localize`:@@admin.policiesApproved:Approved the policies of ${name}:server:.`,
    );
    await this.read();
  }

  protected async load(): Promise<void> {
    this.registry.set(LOADING);
    await this.read();
  }

  protected reload(): Promise<void> {
    return this.read();
  }

  /** Reads the registry again without the loading state, so the page does not jump after an approval. */
  private async read(): Promise<void> {
    try {
      this.registry.set({
        status: 'ready',
        value: await firstValueFrom(this.adminApi.getAdminRegistry()),
      });
    } catch (error) {
      this.registry.set({ status: 'error', failure: toApiFailure(error) });
    }
    try {
      this.servers.set(await firstValueFrom(this.adminApi.listAdminServers()));
      this.serversRead = true;
    } catch {
      // The registry above is the view; a failed read of the servers only leaves out the connection cards.
      this.servers.set([]);
      this.serversRead = false;
    }
    try {
      this.switches.set((await firstValueFrom(this.adminApi.listAdminKillSwitches())).switches);
    } catch {
      // The switches are an addition to this view; their own page reports a failed read.
      this.switches.set([]);
    }
    try {
      this.marks.set((await firstValueFrom(this.adminApi.listAdminAlwaysConfirm())).marks);
    } catch {
      // The marks are an addition to this view; the toggle of each tool still shows its own state.
      this.marks.set([]);
    }
    this.hintsDone = Promise.all([this.hintsDone, this.readHints()]).then(() => undefined);
  }

  /**
   * The list carries riskHint for a pending tool of a foreign server. Only when an entry lacks it (a gateway that does not
   * send it yet) the pending definition is read, once per definition, a few at a time.
   */
  private async readHints(): Promise<void> {
    const state = this.registry();
    if (state.status !== 'ready') {
      return;
    }
    const foreignIds = new Set(
      this.servers()
        .filter((entry) => entry.kind === 'foreign')
        .map((entry) => entry.serverId),
    );
    const wanted = state.value
      .filter((server) => foreignIds.has(server.serverId))
      .flatMap((server) =>
        server.tools
          .filter(
            (tool) =>
              tool.status === 'pending_approval' &&
              tool.source === 'adapter' &&
              tool.riskHint === undefined,
          )
          .map((tool) => ({
            serverId: server.serverId,
            tool: tool.name,
            hash: tool.definitionHash,
          })),
      )
      .filter((entry) => !this.hintReads.has(`${entry.serverId}/${entry.tool}#${entry.hash}`));
    for (const entry of wanted) {
      this.hintReads.add(`${entry.serverId}/${entry.tool}#${entry.hash}`);
    }
    const queue = [...wanted];
    const worker = async (): Promise<void> => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        try {
          const pending = await firstValueFrom(
            this.adminApi.getAdminPendingTool(next.serverId, next.tool),
          );
          if (pending.riskHint !== undefined && pending.pendingHash === next.hash) {
            const risk = pending.riskHint;
            this.hints.update((map) =>
              new Map(map).set(`${next.serverId}/${next.tool}`, { hash: next.hash, risk }),
            );
          }
        } catch {
          // The tool then stays out of a batch with its reason; the next read of the registry tries again.
          this.hintReads.delete(`${next.serverId}/${next.tool}#${next.hash}`);
        }
      }
    };
    await Promise.all(Array.from({ length: HINT_READS_AT_ONCE }, worker));
  }

  /** A server with something waiting is open from the start; the user can still close it. */
  protected isOpen(row: ServerRow): boolean {
    const id = row.server.serverId;
    return this.opened().has(id) || (row.pendingCount > 0 && !this.closedByUser().has(id));
  }

  protected toggleServer(row: ServerRow): void {
    const id = row.server.serverId;
    if (this.isOpen(row)) {
      this.opened.update((set) => removeFrom(set, id));
      this.closedByUser.update((set) => addTo(set, id));
    } else {
      this.opened.update((set) => addTo(set, id));
      this.closedByUser.update((set) => removeFrom(set, id));
    }
  }

  protected toggleDiff(key: string): void {
    this.diffOpen.update((set) => (set.has(key) ? removeFrom(set, key) : addTo(set, key)));
  }

  protected onResumeHandled(): void {
    this.resumeApproval.set(null);
    this.resumedFromMfa.set(false);
  }

  protected async onApproved(tool: ToolRow): Promise<void> {
    this.diffOpen.update((set) => removeFrom(set, tool.key));
    this.mfaReturned.set(false);
    this.resumedFromMfa.set(false);
    this.notifications.success(
      $localize`:@@admin.approved:Approved the definition of ${tool.name}:tool:.`,
    );
    await this.read();
  }

  /** Picked, and still the definition that was picked: a changed hash drops the pick, nobody chose that one. */
  protected isSelected(tool: ToolRow): boolean {
    return tool.selectable && this.selection().get(tool.key) === tool.hash;
  }

  protected selectedCount(row: ServerRow): number {
    return row.tools.filter((tool) => this.isSelected(tool)).length;
  }

  protected hasReadOnly(row: ServerRow): boolean {
    return row.tools.some((tool) => tool.selectable && tool.readOnly);
  }

  protected toggleSelected(tool: ToolRow): void {
    this.selection.update((map) => {
      const next = new Map(map);
      if (this.isSelected(tool)) {
        next.delete(tool.key);
      } else {
        next.set(tool.key, tool.hash);
      }
      return next;
    });
    this.batchFailures.update((map) => without(map, tool.key));
  }

  /** Replaces the picks of this server: all that a batch can approve, or only the reading ones. */
  protected selectAll(row: ServerRow, readOnlyOnly: boolean): void {
    const keys = new Set(row.tools.map((tool) => tool.key));
    this.selection.update((map) => {
      const next = new Map([...map].filter(([key]) => !keys.has(key)));
      for (const tool of row.tools) {
        if (tool.selectable && (!readOnlyOnly || tool.readOnly)) {
          next.set(tool.key, tool.hash);
        }
      }
      return next;
    });
    this.batchFailures.update((map) => new Map([...map].filter(([key]) => !keys.has(key))));
  }

  protected clearSelection(row: ServerRow): void {
    const keys = new Set(row.tools.map((tool) => tool.key));
    this.selection.update((map) => new Map([...map].filter(([key]) => !keys.has(key))));
  }

  protected batchLabel(row: ServerRow): string {
    const progress = this.batch();
    if (progress?.serverId === row.server.serverId) {
      const { done, total } = progress;
      return $localize`:@@admin.batchRunning:Approving ${done}:done:/${total}:total:`;
    }
    const count = this.selectedCount(row);
    return $localize`:@@admin.batchApprove:Approve selected (${count}:count:)`;
  }

  protected async approveSelected(row: ServerRow): Promise<void> {
    const picked = row.tools.filter((tool) => this.isSelected(tool));
    if (!picked.length || this.batch()) {
      return;
    }
    if (!(await this.confirmBatch(row, picked))) {
      return;
    }
    const serverId = row.server.serverId;
    const items: BatchItem[] = picked.map((tool) => ({
      key: tool.key,
      serverId,
      tool: tool.tool.name,
      hash: tool.hash,
      ...(tool.classification ? { classification: tool.classification } : {}),
    }));
    if (this.stepUpFirst(serverId, items)) {
      return;
    }
    await this.runBatch(row, items);
  }

  /**
   * A classification of a foreign tool needs a fresh MFA, and the BFF only says so on the first call. Asking before the run
   * starts keeps the whole batch inside one window; what the administrator confirmed is kept for the way to the IdP and
   * carried out after the return ({@link resumeBatch}), which does not ask again, so a login without MFA ends in the stop of
   * the run and not in a loop.
   */
  private stepUpFirst(serverId: string, items: readonly BatchItem[]): boolean {
    if (
      !items.some((item) => item.classification) ||
      items.length > BATCH_MAX_ITEMS ||
      this.mfaFresh()
    ) {
      return false;
    }
    this.resumeStore.save(
      {
        kind: 'approve-batch',
        serverId,
        items: items.map(({ tool, hash, classification }) => ({
          tool,
          hash,
          ...(classification ? { classification } : {}),
        })),
      },
      this.session.username(),
    );
    this.navigation.assign(stepUpUrlFor(undefined, `${ADMIN_PATH}?mfa=ok`, this.navigation.origin));
    return true;
  }

  private mfaFresh(): boolean {
    const until = Date.parse(this.session.me()?.mfaFreshUntil ?? '');
    return Number.isFinite(until) && until - Date.now() >= FRESH_MARGIN_MS;
  }

  /** The batch the administrator confirmed before the MFA, minus every tool whose definition is not the one that was confirmed. */
  private async resumeBatch(intent: ResumeOf<'approve-batch'>): Promise<void> {
    await this.initialLoad;
    await this.hintsDone;
    const registry = this.registry();
    if (registry.status !== 'ready' || !this.serversRead) {
      // Without the list of servers no tool is known to be foreign, and without the registry nothing is known at all: the
      // intent is dropped, and the administrator starts again instead of reading a claim about the definitions.
      this.resumedFromMfa.set(false);
      this.notifications.error(
        $localize`:@@admin.batchResumeLoad:The registry could not be read after the confirmation, so the batch was not sent. Reload the page and start it again.`,
      );
      return;
    }
    const row = this.rows().find((entry) => entry.server.serverId === intent.serverId);
    if (!row || this.batch()) {
      this.resumedFromMfa.set(false);
      return;
    }
    const items: BatchItem[] = [];
    const refused = new Map<string, RowFailure>();
    for (const entry of intent.items) {
      const tool = row.tools.find((candidate) => candidate.tool.name === entry.tool);
      if (!tool?.pending) {
        continue;
      }
      const sameDefinition = tool.hash === entry.hash;
      // The classification is the hint as it stands now: a stored one that differs (a tool of another kind, another hint) is not sent.
      const sameClassification = entry.classification
        ? tool.classification?.risk === entry.classification.risk &&
          tool.classification.action === entry.classification.action
        : tool.selectable && tool.classification === null;
      if (sameDefinition && sameClassification) {
        items.push({
          key: tool.key,
          serverId: intent.serverId,
          tool: entry.tool,
          hash: entry.hash,
          ...(entry.classification ? { classification: entry.classification } : {}),
        });
      } else if (sameDefinition && tool.exclusionText) {
        refused.set(tool.key, { text: tool.exclusionText, tone: 'error' });
      } else {
        refused.set(tool.key, { text: changedAfterPick(), tone: 'warning' });
      }
    }
    this.resumedFromMfa.set(false);
    // The batch is under way: the flag of the return has done its work and must not switch off the step-up of the next one.
    this.mfaReturned.set(false);
    if (items.length) {
      await this.runBatch(row, items, refused);
    } else {
      this.batchFailures.update((map) => new Map([...map, ...refused]));
    }
  }

  /** `carried` are rows that were refused before the run started; they are shown next to the result of the run. */
  private async runBatch(
    row: ServerRow,
    items: readonly BatchItem[],
    carried: ReadonlyMap<string, RowFailure> = new Map(),
  ): Promise<void> {
    const serverId = row.server.serverId;
    this.batchFailures.update(
      (map) =>
        new Map([
          ...[...map].filter(([key]) => !row.tools.some((tool) => tool.key === key)),
          ...carried,
        ]),
    );
    this.batch.set({ serverId, done: 0, total: items.length });
    const result = await approveSequentially(
      items,
      (item) =>
        firstValueFrom(
          this.adminApi.approveAdminTool(item.serverId, item.tool, {
            definitionHash: item.hash,
            ...(item.classification ?? {}),
          }),
        ),
      toApiFailure,
      (done, total) => this.batch.set({ serverId, done, total }),
    );
    const failures = new Map<string, RowFailure>();
    for (const { key, failure } of result.failed) {
      failures.set(
        key,
        failure.code === 'hash_mismatch'
          ? {
              text: changedAfterPick(),
              tone: 'warning',
            }
          : failure.reason === 'risk_lowered' &&
              items.some((item) => item.key === key && item.classification)
            ? { text: loweredByBatch(), tone: 'error' }
            : { text: failureMessage(failure), tone: 'error' },
      );
    }
    this.batchFailures.update((map) => new Map([...map, ...failures]));
    // The skipped ones stay picked, so the run can go on after the administrator has dealt with the confirmation.
    const done = new Set([...result.approved, ...result.failed.map((entry) => entry.key)]);
    this.selection.update((map) => new Map([...map].filter(([key]) => !done.has(key))));
    this.announceBatch(row, items.length, result.approved.length, result.stoppedForStepUp);
    await this.read();
    this.batch.set(null);
  }

  private announceBatch(row: ServerRow, total: number, approved: number, stepUp: boolean): void {
    const name = row.name;
    if (stepUp) {
      this.notifications.error(
        $localize`:@@admin.batchStepUp:The gateway asks for a fresh identity confirmation, so the run stopped after ${approved}:approved: of ${total}:total: tools of ${name}:server:. Run the batch again.`,
      );
    } else if (approved === total) {
      this.notifications.success(
        $localize`:@@admin.batchDone:Approved ${approved}:approved: of ${total}:total: tools of ${name}:server:.`,
      );
    } else {
      this.notifications.error(
        $localize`:@@admin.batchPartial:Approved ${approved}:approved: of ${total}:total: tools of ${name}:server:. The others are marked in the list.`,
      );
    }
  }

  private async confirmBatch(row: ServerRow, picked: readonly ToolRow[]): Promise<boolean> {
    const count = picked.length;
    const name = row.name;
    const fromServer = picked.filter((tool) => tool.tool.source === 'server').length;
    const changed = picked.filter((tool) => tool.tool.change === 'changed').length;
    const parts = [
      $localize`:@@admin.batchConfirm.message:The definitions of ${count}:count: tools of ${name}:server: are approved as the list shows them, without opening the differences. A definition that changes before its turn is refused.`,
    ];
    if (changed) {
      parts.push(
        $localize`:@@admin.batchConfirm.changed:Changed definitions: ${changed}:count:, their differences are not shown here.`,
      );
    }
    if (fromServer) {
      parts.push(
        $localize`:@@admin.batchConfirm.server:Reported by the running server, not reviewed in code: ${fromServer}:count:.`,
      );
    }
    const classified = picked.filter((tool) => tool.classification);
    if (classified.length) {
      const total = classified.length;
      const counts = (['READ_ONLY', 'UPDATE', 'DESTRUCTIVE'] as const)
        .map(
          (risk) =>
            [risk, classified.filter((tool) => tool.classification?.risk === risk).length] as const,
        )
        .filter(([, number]) => number > 0)
        .map(([risk, number]) => `${riskLabel(risk)} ${number}`)
        .join(', ');
      parts.push(
        $localize`:@@admin.batchConfirm.hints:The risk hints of ${name}:server: are applied as the classification of ${total}:count: tools: ${counts}:counts:. To give a tool a higher risk, cancel and classify it on its own.`,
        $localize`:@@admin.batchConfirm.mfa:Classifying needs a fresh confirmation of your identity (MFA). One confirmation covers the whole run.`,
      );
    }
    const confirmed = await firstValueFrom(
      this.dialog
        .open<ConfirmDialog, ConfirmDialogData, boolean>(ConfirmDialog, {
          data: {
            title: $localize`:@@admin.batchConfirm.title:Approve the selected tools?`,
            message: parts.join(' '),
            confirmLabel: $localize`:@@admin.batchConfirm.confirm:Approve ${count}:count:`,
            destructive: true,
          },
        })
        .afterClosed(),
    );
    return confirmed === true;
  }

  protected async onGone(tool: ToolRow): Promise<void> {
    this.diffOpen.update((set) => removeFrom(set, tool.key));
    await this.read();
  }
}

function addTo(set: ReadonlySet<string>, value: string): ReadonlySet<string> {
  return new Set(set).add(value);
}

function without<V>(map: ReadonlyMap<string, V>, key: string): ReadonlyMap<string, V> {
  const next = new Map(map);
  next.delete(key);
  return next;
}

function removeFrom(set: ReadonlySet<string>, value: string): ReadonlySet<string> {
  const next = new Set(set);
  next.delete(value);
  return next;
}
