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
import { ConfirmationLevel, ConfirmationLevelView, MeService } from '../../api/generated';
import { AdminStepUp } from '../../core/admin-step-up';
import { toApiFailure } from '../../core/api-error';
import { LOADING, LoadState } from '../../core/load-state';
import { NotificationService } from '../../core/notification.service';
import { ResumeIntentStore } from '../../core/resume-intent';
import { LEVELS, levelLabel, levelRank } from '../../shared/labels';
import { LoadError } from '../../shared/load-error';
import { Loading } from '../../shared/loading';

const PAGE = '/settings';
/** The value of the select that clears the choice, so the default applies again. */
export const USE_DEFAULT = 'default';

interface Draft {
  choice: ConfirmationLevel | typeof USE_DEFAULT;
}

/**
 * "Settings": the level at which the gateway asks the signed-in user for a code before an operation. The user chooses
 * only at or above the lowest level of the installation, and only when the installation lets users choose. Lowering
 * what the user chose before needs a fresh MFA; the choice is kept across the login and saved again.
 */
@Component({
  selector: 'app-settings-page',
  imports: [FormsModule, MatButtonModule, LoadError, Loading],
  templateUrl: './settings-page.html',
  styleUrl: './settings-page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SettingsPage implements OnInit {
  private readonly meApi = inject(MeService);
  private readonly notifications = inject(NotificationService);
  private readonly router = inject(Router);
  private readonly stepUp = inject(AdminStepUp);
  private readonly resumeStore = inject(ResumeIntentStore);

  /** `mfa=ok` in the URL after the IdP returned from the fresh MFA. */
  readonly mfa = input<string | undefined>();

  protected readonly levelName = levelLabel;
  protected readonly useDefault = USE_DEFAULT;
  protected readonly state = signal<LoadState<ConfirmationLevelView>>(LOADING);
  protected readonly choice = signal<ConfirmationLevel | typeof USE_DEFAULT>(USE_DEFAULT);
  protected readonly busy = signal(false);
  protected readonly problem = signal<string | null>(null);
  private returnedAt = 0;

  protected readonly view = computed(() => {
    const state = this.state();
    return state.status === 'ready' ? state.value : null;
  });
  /** Levels the user may choose: at or above the lowest level. */
  protected readonly options = computed(() => {
    const floor = this.view()?.floor;
    return floor === undefined
      ? []
      : LEVELS.filter((level) => levelRank(level) >= levelRank(floor));
  });
  /** A level the user raised earlier stays while choosing is off; only lower choices stop counting. */
  protected readonly keptRaise = computed(() => {
    const view = this.view();
    return view !== null &&
      !view.userChoice &&
      view.userLevel !== null &&
      levelRank(view.userLevel) > levelRank(view.default)
      ? view.userLevel
      : null;
  });
  protected readonly dirty = computed(() => {
    const view = this.view();
    return view !== null && this.choice() !== (view.userLevel ?? USE_DEFAULT);
  });

  ngOnInit(): void {
    void this.start();
  }

  private async start(): Promise<void> {
    const returning = this.mfa() === 'ok';
    if (!returning) {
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
    const kept = draft?.choice;
    if (view?.userChoice && kept && (kept === USE_DEFAULT || this.options().includes(kept))) {
      this.choice.set(kept);
      this.notifications.success(
        $localize`:@@settings.mfaDraft:Identity confirmed. Check the level and save again.`,
      );
    } else {
      this.notifications.success(
        $localize`:@@settings.mfaRepeat:Identity confirmed. Choose the level again.`,
      );
    }
  }

  protected load(): Promise<void> {
    this.state.set(LOADING);
    return this.read();
  }

  private async read(): Promise<void> {
    try {
      const view = await firstValueFrom(this.meApi.getMyConfirmationLevel());
      this.state.set({ status: 'ready', value: view });
      this.choice.set(view.userLevel ?? USE_DEFAULT);
      this.problem.set(null);
    } catch (error) {
      this.state.set({ status: 'error', failure: toApiFailure(error) });
    }
  }

  protected async save(): Promise<void> {
    const returned = Date.now() - this.returnedAt < 60_000;
    this.returnedAt = 0;
    const view = this.view();
    if (!view || !view.userChoice || !this.dirty() || this.busy()) {
      return;
    }
    const choice = this.choice();
    this.busy.set(true);
    this.problem.set(null);
    try {
      const updated = await firstValueFrom(
        this.meApi.putMyConfirmationLevel({ level: choice === USE_DEFAULT ? null : choice }),
      );
      this.state.set({ status: 'ready', value: updated });
      this.choice.set(updated.userLevel ?? USE_DEFAULT);
      this.notifications.success($localize`:@@settings.saved:Saved your level.`);
    } catch (error) {
      const failure = toApiFailure(error);
      if (this.stepUp.redirectIfRequired(failure, PAGE, { choice } satisfies Draft, returned)) {
        return;
      }
      if (
        failure.code === 'confirmation_level_fixed' ||
        failure.code === 'confirmation_level_below_floor'
      ) {
        // The installation changed after the page was read; the new values explain the refusal.
        await this.read();
        this.problem.set(
          failure.code === 'confirmation_level_fixed'
            ? $localize`:@@settings.fixed:Choosing a level is no longer possible on this installation.`
            : $localize`:@@settings.belowFloor:That level is below the lowest one this installation allows now.`,
        );
        return;
      }
      this.notifications.failure(failure);
    } finally {
      this.busy.set(false);
    }
  }
}
