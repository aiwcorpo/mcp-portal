import { HttpResponse } from '@angular/common/http';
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
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import {
  AdminService,
  ConfirmationLevel,
  SecuritySettings,
  SecuritySettingsView,
} from '../../api/generated';
import { AdminStepUp } from '../../core/admin-step-up';
import { etagOf } from '../../core/admin-etag';
import { ApiFailure, toApiFailure } from '../../core/api-error';
import { LOADING, LoadState } from '../../core/load-state';
import { NotificationService } from '../../core/notification.service';
import { ResumeIntentStore } from '../../core/resume-intent';
import { LEVELS, levelLabel, levelRank } from '../../shared/labels';
import { LoadError } from '../../shared/load-error';
import { Loading } from '../../shared/loading';
import { StateLine } from '../../shared/state-line';
import { AdminNav } from './admin-nav';

const PAGE = '/admin/security';

interface Loaded {
  view: SecuritySettingsView;
  etag: string | null;
}

/** What the form keeps: the six settings, as the administrator edits them. */
export type SecurityForm = SecuritySettings;

/** The form and the document it was edited from, kept for the way to the IdP. */
interface Draft {
  form: SecurityForm;
  base: SecurityForm;
}

type FieldName = keyof SecuritySettings;

export function settingsOf(view: SecuritySettingsView): SecurityForm {
  return {
    adminMfaMaxAge: view.adminMfaMaxAge,
    confirmationFloor: view.confirmationFloor,
    confirmationDefault: view.confirmationDefault,
    confirmationUserChoice: view.confirmationUserChoice,
    requireMfaForAllApprovals: view.requireMfaForAllApprovals,
    autoAcceptDescriptionChanges: view.autoAcceptDescriptionChanges,
  };
}

function sameSettings(a: SecurityForm, b: SecurityForm): boolean {
  return (Object.keys(a) as FieldName[]).every((name) => a[name] === b[name]);
}

/**
 * "Security settings" (C12 over C5): the window of the fresh MFA, the levels of the confirmation code, whether users may
 * choose their own, the MFA for every approval and the automatic acceptance of a changed description. The form is built
 * from the bounds that the gateway reports with the document; nothing is hard-coded here, and a control the bounds close
 * says why. A change that loosens anything needs a fresh MFA: the form is kept across the login and saved again.
 */
@Component({
  selector: 'app-security-page',
  imports: [FormsModule, MatButtonModule, AdminNav, LoadError, Loading, StateLine],
  templateUrl: './security-page.html',
  styleUrls: ['./admin-common.scss', './security-page.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SecurityPage implements OnInit {
  private readonly adminApi = inject(AdminService);
  private readonly notifications = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly stepUp = inject(AdminStepUp);
  private readonly resumeStore = inject(ResumeIntentStore);

  /** `mfa=ok` in the URL after the IdP returned from the fresh MFA. */
  readonly mfa = input<string | undefined>();

  protected readonly levels = LEVELS;
  protected readonly levelName = levelLabel;
  protected readonly state = signal<LoadState<Loaded>>(LOADING);
  protected readonly form = signal<SecurityForm | null>(null);
  protected readonly busy = signal(false);
  /** The error of the gateway for one field, shown under it. */
  protected readonly problems = signal<Partial<Record<FieldName, string>>>({});
  private returnedAt = 0;

  protected readonly view = computed(() => {
    const state = this.state();
    return state.status === 'ready' ? state.value.view : null;
  });
  protected readonly bounds = computed(() => this.view()?.bounds ?? null);
  protected readonly dirty = computed(() => {
    const view = this.view();
    const form = this.form();
    return view !== null && form !== null && !sameSettings(settingsOf(view), form);
  });
  protected readonly windowLocked = computed(() => {
    const window = this.bounds()?.adminMfaMaxAge;
    return window !== undefined && window.min >= window.max;
  });
  protected readonly floorLocked = computed(() => {
    const minimum = this.bounds()?.confirmationFloorMinimum;
    return minimum !== undefined && levelRank(minimum) >= levelRank('writes');
  });
  protected readonly windowError = computed(() => {
    const window = this.bounds()?.adminMfaMaxAge;
    const value = this.form()?.adminMfaMaxAge;
    if (!window || value === undefined) {
      return null;
    }
    const { min, max } = window;
    return Number.isInteger(value) && value >= min && value <= max
      ? null
      : $localize`:@@security.errWindow:Enter a whole number of seconds from ${min}:min: to ${max}:max:.`;
  });
  protected readonly valid = computed(() => this.windowError() === null);

  ngOnInit(): void {
    void this.start();
  }

  private async start(): Promise<void> {
    const returning = this.mfa() === 'ok';
    if (!returning) {
      // A form kept for an IdP round trip that was abandoned must not come back with a later ?mfa=ok.
      this.resumeStore.discard('admin-draft');
    }
    await this.read();
    if (!returning) {
      return;
    }
    this.returnedAt = Date.now();
    void this.router.navigate([], { queryParams: { mfa: null }, replaceUrl: true });
    const draft = this.stepUp.takeDraft<Draft>(PAGE);
    const view = this.view();
    if (view && draft && this.isDraft(draft) && sameSettings(draft.base, settingsOf(view))) {
      this.form.set({ ...draft.form });
      this.notifications.success(
        $localize`:@@security.mfaDraft:Identity confirmed. Check the form and save again.`,
      );
    } else if (view && draft) {
      this.notifications.failure({ code: 'precondition_failed', status: 412 });
    } else {
      this.notifications.success(
        $localize`:@@security.mfaRepeat:Identity confirmed. Repeat the change.`,
      );
    }
  }

  private isDraft(draft: Draft): boolean {
    const complete = (value: unknown): value is SecurityForm => {
      const candidate = value as Record<string, unknown> | null;
      return (
        candidate !== null &&
        typeof candidate === 'object' &&
        Number.isInteger(candidate['adminMfaMaxAge']) &&
        LEVELS.includes(candidate['confirmationFloor'] as ConfirmationLevel) &&
        LEVELS.includes(candidate['confirmationDefault'] as ConfirmationLevel) &&
        typeof candidate['confirmationUserChoice'] === 'boolean' &&
        typeof candidate['requireMfaForAllApprovals'] === 'boolean' &&
        typeof candidate['autoAcceptDescriptionChanges'] === 'boolean'
      );
    };
    return complete(draft?.form) && complete(draft?.base);
  }

  protected load(): Promise<void> {
    this.state.set(LOADING);
    return this.read();
  }

  /** Reads the document again; the form takes its values, so what the administrator typed is replaced. */
  private async read(): Promise<void> {
    try {
      const response: HttpResponse<SecuritySettingsView> = await firstValueFrom(
        this.adminApi.getAdminSecuritySettings('response'),
      );
      const view = response.body;
      if (!view) {
        throw new Error('empty answer');
      }
      this.state.set({ status: 'ready', value: { view, etag: etagOf(response) } });
      this.form.set(settingsOf(view));
      this.problems.set({});
    } catch (error) {
      this.state.set({ status: 'error', failure: toApiFailure(error) });
    }
  }

  protected change(change: Partial<SecurityForm>): void {
    this.form.update((current) => {
      if (!current) {
        return current;
      }
      const next = { ...current, ...change };
      // The default is never below the lowest level, so raising the lowest one carries it along.
      if (levelRank(next.confirmationDefault) < levelRank(next.confirmationFloor)) {
        next.confirmationDefault = next.confirmationFloor;
      }
      return next;
    });
    this.problems.update((current) => {
      const next = { ...current };
      for (const name of Object.keys(change) as FieldName[]) {
        delete next[name];
      }
      return next;
    });
  }

  /** "300 s (5 min)": the window is stored in seconds, people think in minutes. */
  protected seconds(value: number): string {
    return `${value} s (${Math.round(value / 6) / 10} min)`;
  }

  protected setWindow(value: unknown): void {
    this.change({ adminMfaMaxAge: typeof value === 'number' ? value : Number.NaN });
  }

  /** Below the lowest floor the gateway accepts now; the option stays visible so the limit can be read. */
  protected floorDisabled(level: ConfirmationLevel): boolean {
    const minimum = this.bounds()?.confirmationFloorMinimum;
    return minimum !== undefined && levelRank(level) < levelRank(minimum);
  }

  protected defaultDisabled(level: ConfirmationLevel): boolean {
    const floor = this.form()?.confirmationFloor;
    return floor !== undefined && levelRank(level) < levelRank(floor);
  }

  protected async save(): Promise<void> {
    const returned = Date.now() - this.returnedAt < 60_000;
    this.returnedAt = 0;
    const current = this.state();
    const form = this.form();
    if (current.status !== 'ready' || !form || !this.valid() || !this.dirty() || this.busy()) {
      return;
    }
    if (!current.value.etag) {
      this.notifications.failure({ code: 'precondition_required', status: 428 });
      return;
    }
    this.busy.set(true);
    this.problems.set({});
    try {
      const response: HttpResponse<SecuritySettingsView> = await firstValueFrom(
        this.adminApi.putAdminSecuritySettings(current.value.etag, form, 'response'),
      );
      const view = response.body;
      if (!view) {
        throw new Error('empty answer');
      }
      this.state.set({ status: 'ready', value: { view, etag: etagOf(response) } });
      this.form.set(settingsOf(view));
      this.notifications.success($localize`:@@security.saved:Saved the security settings.`);
    } catch (error) {
      await this.failed(toApiFailure(error), form, settingsOf(current.value.view), returned);
    } finally {
      this.busy.set(false);
    }
  }

  private async failed(
    failure: ApiFailure,
    form: SecurityForm,
    base: SecurityForm,
    returned: boolean,
  ): Promise<void> {
    if (this.stepUp.redirectIfRequired(failure, PAGE, { form, base } satisfies Draft, returned)) {
      return;
    }
    if (failure.code === 'precondition_failed') {
      await this.read();
      this.notifications.failure(failure);
      return;
    }
    const field = this.fieldOf(failure);
    if (field) {
      // The bounds may have moved since the page was read; the new ones are shown, the typed values stay.
      await this.refreshBounds();
      this.problems.set({ [field]: this.problemText(failure) });
      return;
    }
    this.notifications.failure(failure);
  }

  /**
   * Takes the bounds of the document as they are now and nothing else: the values and the ETag stay those the form was
   * edited from, so a save after someone else's change is refused with 412 instead of silently undoing it.
   */
  private async refreshBounds(): Promise<void> {
    try {
      const response = await firstValueFrom(this.adminApi.getAdminSecuritySettings('response'));
      const current = this.state();
      if (response.body && current.status === 'ready') {
        this.state.set({
          status: 'ready',
          value: {
            view: { ...current.value.view, bounds: response.body.bounds },
            etag: current.value.etag,
          },
        });
      }
    } catch {
      // The error of the field is still shown; the next load shows the failure of the read.
    }
  }

  private fieldOf(failure: ApiFailure): FieldName | null {
    switch (failure.code) {
      case 'admin_mfa_max_age_out_of_range':
        return 'adminMfaMaxAge';
      case 'confirmation_floor_below_minimum':
        return 'confirmationFloor';
      case 'confirmation_default_below_floor':
        return 'confirmationDefault';
      case 'confirmation_user_choice_not_allowed':
        return 'confirmationUserChoice';
      case 'auto_accept_not_allowed':
        return 'autoAcceptDescriptionChanges';
      default:
        return null;
    }
  }

  private problemText(failure: ApiFailure): string {
    switch (failure.code) {
      case 'admin_mfa_max_age_out_of_range': {
        const { min, max } = failure;
        return min !== undefined && max !== undefined
          ? $localize`:@@security.rejWindowRange:The gateway accepts ${min}:min: to ${max}:max: seconds now.`
          : $localize`:@@security.rejWindow:The fresh MFA window is outside the range the gateway accepts now.`;
      }
      case 'confirmation_floor_below_minimum':
        return failure.minimum
          ? $localize`:@@security.rejFloorMinimum:The lowest level cannot be below "${levelLabel(failure.minimum)}:minimum:" now.`
          : $localize`:@@security.rejFloor:The lowest level is below the minimum the gateway accepts now.`;
      case 'confirmation_default_below_floor':
        return $localize`:@@security.rejDefault:The default level cannot be lower than the lowest level.`;
      case 'confirmation_user_choice_not_allowed':
        return $localize`:@@security.rejChoice:The operator of this installation does not allow users to choose.`;
      default:
        return $localize`:@@security.rejAutoAccept:The operator of this installation does not allow this.`;
    }
  }
}
