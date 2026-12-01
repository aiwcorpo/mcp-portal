import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from '@angular/material/dialog';
import { MatButtonModule } from '@angular/material/button';
import { Risk, ToolAction } from '../../api/generated';
import { StateLine } from '../../shared/state-line';
import { riskLabel } from '../../shared/labels';
import {
  Classification,
  actionsFor,
  allowedPair,
  belowFloor,
  knownFloor,
  risksFor,
} from './classification';

export interface ClassifyDialogData {
  /** Gateway-prefixed name of the tool. */
  toolName: string;
  /** What the foreign server says about the tool (annotations), already neutralised: untrusted hints, never defaults. */
  hints: readonly string[];
  /** The classification an administrator gave this tool earlier; shown as a suggestion, never applied by itself. */
  previous: Classification | null;
  /** The tool belongs to a foreign server: it takes any risk, where an adapter tool is read only. */
  foreign: boolean;
  /**
   * The hint of the gateway for a tool of a foreign server (from its annotations and its name), if it sent one.
   * It is a floor, not a default: nothing is preselected, and choosing below it needs a confirmation.
   */
  riskHint: Risk | null;
  /** The choice that was just refused, so that the dialog opens with it again, and why. */
  retry: { choice: Classification; message: string } | null;
}

const ACTION_LABELS: Record<ToolAction, () => string> = {
  read: () => $localize`:@@classify.action.read:read: reads data`,
  update: () => $localize`:@@classify.action.update:update: changes data`,
  delete: () => $localize`:@@classify.action.delete:delete: deletes data`,
  admin: () => $localize`:@@classify.action.admin:admin: administrative operation`,
};

/**
 * Classification of a tool that comes from an adapter or a foreign server. The source does not say how dangerous a tool
 * is, so the administrator does, once, when approving it. Nothing is preselected: the hints of the server are text to
 * read, and a wrong READ_ONLY would let the tool change data without a code from the Authenticator.
 */
@Component({
  selector: 'app-classify-dialog',
  imports: [MatDialogModule, MatButtonModule, StateLine],
  templateUrl: './classify-dialog.html',
  styleUrl: './classify-dialog.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClassifyDialog {
  protected readonly data = inject<ClassifyDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject<MatDialogRef<ClassifyDialog, Classification>>(MatDialogRef);

  protected readonly foreign = this.data.foreign;
  protected readonly risks = risksFor(this.foreign);
  protected readonly floor = knownFloor(this.data.riskHint, this.data.previous?.risk ?? null);
  protected readonly riskLabel = riskLabel;
  protected readonly actionLabel = (action: ToolAction): string => ACTION_LABELS[action]();
  protected readonly previousText = this.data.previous
    ? `${riskLabel(this.data.previous.risk)} (${this.data.previous.risk}, ${this.data.previous.action})`
    : null;

  protected readonly risk = signal<Risk | null>(this.data.retry?.choice.risk ?? null);
  protected readonly action = signal<ToolAction | null>(this.data.retry?.choice.action ?? null);
  protected readonly actions = computed(() => {
    const risk = this.risk();
    return risk ? actionsFor(risk, this.foreign) : [];
  });
  protected readonly ready = computed(() => allowedPair(this.risk(), this.action(), this.foreign));
  /** The choice is below the floor the portal knows: approving it is a lowering and needs a fresh MFA. */
  protected readonly lowers = computed(() => {
    const risk = this.risk();
    return risk !== null && belowFloor(risk, this.floor);
  });
  protected readonly hintLabel = this.data.riskHint ? riskLabel(this.data.riskHint) : '';

  protected chooseRisk(risk: Risk): void {
    this.risk.set(risk);
    const allowed = actionsFor(risk, this.foreign);
    // A single possible action is no choice (READ_ONLY has only read); with two the administrator picks.
    this.action.set(
      allowed.length === 1 ? allowed[0] : allowed.includes(this.action()!) ? this.action() : null,
    );
  }

  protected chooseAction(action: ToolAction): void {
    this.action.set(action);
  }

  protected confirm(): void {
    const risk = this.risk();
    const action = this.action();
    if (risk && action && allowedPair(risk, action, this.foreign)) {
      this.dialogRef.close({ risk, action });
    }
  }
}
