import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatButtonModule } from '@angular/material/button';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AdminService } from '../../api/generated';
import { AdminStepUp } from '../../core/admin-step-up';
import { toApiFailure } from '../../core/api-error';
import { failureMessage } from '../../core/error-messages';
import { NotificationService } from '../../core/notification.service';
import { StateLine } from '../../shared/state-line';
import { AdminNav } from './admin-nav';
import {
  EMPTY_FOREIGN_FORM,
  FOREIGN_MODES,
  ForeignForm,
  NONE_WARNING,
  PLAIN_WITH_CREDENTIAL,
  carriesCredential,
  foreignBody,
  foreignErrors,
  modeLabel,
  modeWarning,
  plainHttpUrl,
} from './foreign-server';

const PAGE = '/admin/servers/foreign/new';

/**
 * "Add foreign server": an MCP server that is not built on the platform starter and that the connector serves. The
 * gateway reads nothing from its address except through the connector, so the administrator says here how the server is
 * authenticated, which of its tools are published and under which names. Adding needs a fresh MFA; the form (it holds
 * no secret) survives the trip to the IdP.
 */
@Component({
  selector: 'app-foreign-add-page',
  imports: [FormsModule, MatButtonModule, RouterLink, AdminNav, StateLine],
  templateUrl: './foreign-add-page.html',
  styleUrls: ['./admin-common.scss', './foreign-server.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ForeignAddPage implements OnInit {
  private readonly adminApi = inject(AdminService);
  private readonly notifications = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly stepUp = inject(AdminStepUp);

  /** `mfa=ok` in the URL after the IdP returned from the fresh MFA. */
  readonly mfa = input<string | undefined>();

  protected readonly form = signal<ForeignForm>({ ...EMPTY_FOREIGN_FORM });
  protected readonly touched = signal(false);
  protected readonly busy = signal(false);
  /** Why the gateway or the connector refused the last attempt, in plain words. */
  protected readonly refusal = signal<string | null>(null);
  private returnedAt = 0;

  /** Written as text because a brace in a template message would start an ICU expression. */
  protected readonly credentialToken = '{credential}';
  protected readonly modes = FOREIGN_MODES;
  protected readonly modeLabel = modeLabel;
  protected readonly noneWarning = NONE_WARNING;
  protected readonly errors = computed(() => foreignErrors(this.form()));
  protected readonly valid = computed(() => Object.keys(this.errors()).length === 0);
  protected readonly modeWarning = computed(() => modeWarning(this.form().mode));
  protected readonly plain = computed(() => plainHttpUrl(this.form().foreignUrl));
  protected readonly plainWithCredential = computed(() =>
    this.plain() && this.form().allowPlainHttp && carriesCredential(this.form().mode)
      ? PLAIN_WITH_CREDENTIAL()
      : null,
  );

  ngOnInit(): void {
    if (this.mfa() !== 'ok') {
      return;
    }
    this.returnedAt = Date.now();
    const draft = this.stepUp.takeDraft<ForeignForm>(PAGE);
    void this.router.navigate([], { queryParams: { mfa: null }, replaceUrl: true });
    if (draft && typeof draft === 'object' && typeof draft.foreignUrl === 'string') {
      this.form.set({ ...EMPTY_FOREIGN_FORM, ...draft });
      this.notifications.success(
        $localize`:@@foreignAdd.mfaDraft:Identity confirmed. Check the form and add the server again.`,
      );
    } else {
      this.notifications.success(
        $localize`:@@foreignAdd.mfaRepeat:Identity confirmed. Repeat the operation.`,
      );
    }
  }

  protected change(change: Partial<ForeignForm>): void {
    this.form.update((current) => ({ ...current, ...change }));
  }

  protected chooseMode(mode: ForeignForm['mode']): void {
    this.change({
      mode,
      // A confirmation given for another mode is not a confirmation of this one.
      noneAcknowledged: false,
      noneAgentsAllowed: false,
    });
  }

  protected async save(): Promise<void> {
    const returned = Date.now() - this.returnedAt < 60_000;
    this.returnedAt = 0;
    this.touched.set(true);
    this.refusal.set(null);
    if (!this.valid() || this.busy()) {
      return;
    }
    const form = this.form();
    this.busy.set(true);
    try {
      const added = await firstValueFrom(this.adminApi.createAdminForeignServer(foreignBody(form)));
      const id = added.serverId;
      this.notifications.success(
        $localize`:@@foreignAdd.added:Added the foreign server ${id}:server:. It has no tools until you approve its connection and its tools on the Approvals screen.`,
      );
      await this.router.navigate(['/admin/servers/foreign', id]);
    } catch (error) {
      const failure = toApiFailure(error);
      if (this.stepUp.redirectIfRequired(failure, PAGE, form, returned)) {
        return;
      }
      if (failure.code === 'server_rejected' || failure.code === 'server_exists') {
        this.refusal.set(failureMessage(failure));
      } else {
        this.notifications.failure(failure);
      }
    } finally {
      this.busy.set(false);
    }
  }
}
