import { Risk, ToolAction } from '../../api/generated';
import { RISK_ORDER } from './definition-diff';

/** What an administrator gives a tool of an adapter: the gateway keeps both and Cedar takes them from there. */
export interface Classification {
  risk: Risk;
  action: ToolAction;
}

/**
 * The actions that fit a risk, as the gateway checks them: read is for READ_ONLY, update for UPDATE, delete for
 * DESTRUCTIVE, and admin for UPDATE or DESTRUCTIVE.
 */
export const FITTING_ACTIONS: Record<Risk, readonly ToolAction[]> = {
  READ_ONLY: ['read'],
  UPDATE: ['update', 'admin'],
  DESTRUCTIVE: ['delete', 'admin'],
};

/**
 * An adapter server (adapter 2.x) is read only: the gateway refuses any other classification of its tool with
 * 422 classification_not_allowed. A tool of a foreign server is bound by the tool and the group instead of a resource, so
 * it takes any risk.
 */
export const RISKS: readonly Risk[] = ['READ_ONLY'];
export const FOREIGN_RISKS: readonly Risk[] = ['READ_ONLY', 'UPDATE', 'DESTRUCTIVE'];

export function risksFor(foreign: boolean): readonly Risk[] {
  return foreign ? FOREIGN_RISKS : RISKS;
}

export function actionsFor(risk: Risk, foreign: boolean): readonly ToolAction[] {
  return risksFor(foreign).includes(risk) ? FITTING_ACTIONS[risk] : [];
}

export function allowedPair(
  risk: Risk | null,
  action: ToolAction | null,
  foreign = false,
): boolean {
  return risk !== null && action !== null && actionsFor(risk, foreign).includes(action);
}

/**
 * The risk floor of a foreign tool as far as the portal knows it: the hint of the annotations and the classification given
 * earlier. The gateway keeps the real floor (it also holds the hints of earlier versions), so this is never more than it,
 * and a choice the gateway still sees as lowering comes back as 422 risk_lowered.
 */
export function knownFloor(hint: Risk | null, earlier: Risk | null): Risk | null {
  if (hint === null) {
    return earlier;
  }
  if (earlier === null) {
    return hint;
  }
  return RISK_ORDER[hint] >= RISK_ORDER[earlier] ? hint : earlier;
}

export function belowFloor(choice: Risk, floor: Risk | null): boolean {
  return floor !== null && RISK_ORDER[choice] < RISK_ORDER[floor];
}
