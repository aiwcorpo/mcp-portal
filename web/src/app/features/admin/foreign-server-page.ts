import { DatePipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  AdminService,
  Catalog,
  Foreign,
  ForeignServerView,
  ServerConfig,
} from '../../api/generated';
import { etagOf } from '../../core/admin-etag';
import { AdminStepUp } from '../../core/admin-step-up';
import { toApiFailure } from '../../core/api-error';
import { LOADING, LoadState } from '../../core/load-state';
import { NotificationService } from '../../core/notification.service';
import { LoadError } from '../../shared/load-error';
import { Loading } from '../../shared/loading';
import { SafeTextPipe } from '../../shared/safe-text.pipe';
import { StateLine } from '../../shared/state-line';
import { AdminSystemNames } from './system-names';
import { AdminNav } from './admin-nav';
import { modeName } from './foreign-server';
import { lastErrorText, statusLabel, statusTone } from './server-connection';

interface Loaded {
  view: ForeignServerView;
  /** The server as the list of servers shows it: its status, last error and the connection that waits for approval. */
  server: ServerConfig | null;
}

export function connectorStatusText(status: Foreign['status']): string {
  switch (status) {
    case 'ok':
      return $localize`:@@foreignStatus.ok:The connector reached the server and completed the TLS handshake.`;
    case 'address_refused':
      return $localize`:@@foreignStatus.addressRefused:The connector refuses to connect to this address.`;
    case 'unreachable':
      return $localize`:@@foreignStatus.unreachable:The connector could not reach the server.`;
    case 'tls_handshake_failed':
      return $localize`:@@foreignStatus.handshake:The connector reached the server but could not complete the TLS handshake.`;
    case 'certificate_changed':
      return $localize`:@@foreignStatus.changed:The server presents a different certificate than the approved one. Calls are refused until the new one is approved on the Approvals screen.`;
  }
}

export function catalogStatusText(status: Catalog['status']): string {
  switch (status) {
    case 'pending':
      return $localize`:@@foreignCatalog.pending:The connector is still reading the tools of the server.`;
    case 'ready':
      return $localize`:@@foreignCatalog.ready:The tool list is ready.`;
    case 'failed':
      return $localize`:@@foreignCatalog.failed:The connector could not build the tool list. It keeps the last good one, if there is one.`;
  }
}

/**
 * A foreign server after it was added: the settings the gateway holds and what the connector last reported about the
 * leg to the server (certificate, tool list, entries it had to leave out). The report is the connector's answer to the
 * last push of the settings, so Refresh asks the gateway to probe again and read it anew.
 */
@Component({
  selector: 'app-foreign-server-page',
  imports: [
    DatePipe,
    MatButtonModule,
    RouterLink,
    AdminNav,
    LoadError,
    Loading,
    SafeTextPipe,
    StateLine,
  ],
  templateUrl: './foreign-server-page.html',
  styleUrls: ['./admin-common.scss', './foreign-server.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ForeignServerPage implements OnInit {
  private readonly adminApi = inject(AdminService);
  private readonly notifications = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly stepUp = inject(AdminStepUp);
  protected readonly names = inject(AdminSystemNames);

  /** The route parameter. */
  readonly serverId = input.required<string>();

  /** `mfa=ok` in the URL after the IdP returned from the fresh MFA that enabling needs. */
  readonly mfa = input<string | undefined>();

  protected readonly state = signal<LoadState<Loaded>>(LOADING);
  protected readonly refreshing = signal(false);
  protected readonly switching = signal(false);
  private returnedAt = 0;
  protected readonly modeName = modeName;
  protected readonly connectorStatus = connectorStatusText;
  protected readonly catalogStatus = catalogStatusText;

  protected readonly view = computed(() => {
    const state = this.state();
    if (state.status !== 'ready') {
      return null;
    }
    const { view, server } = state.value;
    const header = view.auth.header;
    return {
      view,
      server,
      name: this.names.name(view.system),
      mode: view.auth.mode,
      header,
      plain: view.foreignUrl.toLowerCase().startsWith('http://'),
      include: view.tools.include ?? null,
      serverStatus: server ? statusLabel(server.status) : null,
      serverTone: server ? statusTone(server.status) : 'neutral',
      lastError: server?.lastError ? lastErrorText(server.lastError) : null,
      certificate: view.foreign?.certificate ?? null,
      skipped: view.catalog?.skipped ?? 0,
    };
  });

  ngOnInit(): void {
    if (this.mfa() === 'ok') {
      this.returnedAt = Date.now();
      void this.router.navigate([], { queryParams: { mfa: null }, replaceUrl: true });
      this.notifications.success(
        $localize`:@@foreignDetail.mfaDone:Identity confirmed. Enable the server again.`,
      );
    }
    void this.names.load();
    void this.load();
  }

  protected async load(): Promise<void> {
    this.state.set(LOADING);
    await this.read();
  }

  private async read(): Promise<void> {
    const id = this.serverId();
    try {
      const view = await firstValueFrom(this.adminApi.getAdminForeignServer(id));
      let server: ServerConfig | null = null;
      try {
        server = await firstValueFrom(this.adminApi.getAdminServer(id));
      } catch {
        // The detail is the foreign view; the connection card of the list is an addition to it.
        server = null;
      }
      this.state.set({ status: 'ready', value: { view, server } });
    } catch (error) {
      this.state.set({ status: 'error', failure: toApiFailure(error) });
    }
  }

  /** Probes the server again and reads what the connector reports; it approves nothing and needs no fresh MFA. */
  protected async refresh(): Promise<void> {
    if (this.refreshing()) {
      return;
    }
    this.refreshing.set(true);
    try {
      await firstValueFrom(this.adminApi.refreshAdminServer(this.serverId()));
      await this.read();
    } catch (error) {
      this.notifications.failure(toApiFailure(error));
    } finally {
      this.refreshing.set(false);
    }
  }

  /**
   * Switches a disabled server back on. Only switching off goes without a fresh MFA, so this one may send the browser to
   * the IdP; the page comes back with `mfa=ok` and the administrator presses the button again.
   */
  protected async enable(): Promise<void> {
    const returned = Date.now() - this.returnedAt < 60_000;
    this.returnedAt = 0;
    if (this.switching()) {
      return;
    }
    const id = this.serverId();
    this.switching.set(true);
    try {
      const response = await firstValueFrom(this.adminApi.getAdminForeignServer(id, 'response'));
      const etag = etagOf(response);
      if (!etag) {
        this.notifications.failure({ code: 'precondition_required', status: 428 });
        return;
      }
      await firstValueFrom(this.adminApi.updateAdminForeignServer(etag, id, { enabled: true }));
      this.notifications.success(
        $localize`:@@foreignDetail.enabledDone:Enabled the server ${id}:server:.`,
      );
      await this.read();
    } catch (error) {
      const failure = toApiFailure(error);
      if (
        !this.stepUp.redirectIfRequired(
          failure,
          `/admin/servers/foreign/${id}`,
          undefined,
          returned,
        )
      ) {
        this.notifications.failure(failure);
        if (failure.code === 'precondition_failed') {
          await this.read();
        }
      }
    } finally {
      this.switching.set(false);
    }
  }
}
