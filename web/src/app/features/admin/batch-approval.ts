import { Risk, RegistryTool } from '../../api/generated';
import { ApiFailure } from '../../core/api-error';
import { Classification, FITTING_ACTIONS } from './classification';
import { RISK_ORDER } from './definition-diff';

/**
 * Why a pending definition is not part of a batch. A risk lowering needs the fresh MFA and a confirmation of its own, a
 * definition of an adapter needs a classification that only the administrator can give, and a tool of a foreign server
 * whose risk hint is not known (yet) cannot be classified by it.
 */
export type BatchExclusion = 'risk-lowered' | 'needs-classification' | 'hint-unknown';

/**
 * What the batch knows about the server of a tool. A foreign server publishes tools without risk and action, only with
 * the hint of the gateway, which is the risk floor: the batch may apply that hint as the classification.
 */
export interface BatchServer {
  foreign: boolean;
  /** The risk hint of the pending definition; null when the gateway gave none or it was not read yet. */
  hint: Risk | null;
  /** The risk of the approved entry of the same tool, when there is one: the floor that classifying at the hint may fall below. */
  earlier?: Risk | null;
}

export const PLAIN_SERVER: BatchServer = { foreign: false, hint: null };

/**
 * The gateway sets riskLowered on every entry of a foreign server whose floor is above READ_ONLY, which a hint above READ_ONLY
 * alone already causes, so the flag proves a lowering only when the hint itself cannot be the reason: a READ_ONLY hint (the floor
 * then comes from an earlier version or classification), or an approved entry above the hint.
 */
function lowersBelowFloor(tool: RegistryTool, server: BatchServer): boolean {
  if (tool.riskLowered !== true || server.hint === null) {
    return false;
  }
  return (
    server.hint === 'READ_ONLY' ||
    (server.earlier != null && RISK_ORDER[server.earlier] > RISK_ORDER[server.hint])
  );
}

/** A pending entry of a foreign server that comes from the connector: it has no risk and action of its own. */
function classifiedByHint(tool: RegistryTool, server: BatchServer): boolean {
  return server.foreign && tool.source === 'adapter';
}

export function batchExclusion(
  tool: RegistryTool,
  server: BatchServer = PLAIN_SERVER,
): BatchExclusion | null {
  if (tool.status !== 'pending_approval') {
    return null;
  }
  const byHint = classifiedByHint(tool, server);
  if (tool.riskLowered === true && !byHint) {
    return 'risk-lowered';
  }
  if (byHint) {
    if (server.hint === null) {
      return 'hint-unknown';
    }
    return lowersBelowFloor(tool, server) ? 'risk-lowered' : null;
  }
  // Same test as the single approval (ToolDiff.fromAdapter): an adapter entry is approved only together with a classification.
  if (tool.source === 'adapter' || tool.risk === undefined || tool.action === undefined) {
    return 'needs-classification';
  }
  return null;
}

export function inBatch(tool: RegistryTool, server: BatchServer = PLAIN_SERVER): boolean {
  return tool.status === 'pending_approval' && batchExclusion(tool, server) === null;
}

/** The classification the batch sends for the tool: the hint with its first fitting action, or none when the entry has its own. */
export function batchClassification(
  tool: RegistryTool,
  server: BatchServer,
): Classification | null {
  if (!classifiedByHint(tool, server) || server.hint === null) {
    return null;
  }
  return { risk: server.hint, action: FITTING_ACTIONS[server.hint][0] };
}

export interface BatchItem {
  key: string;
  serverId: string;
  tool: string;
  /** The hash the administrator saw in the list; the gateway refuses it if the definition changed since. */
  hash: string;
  /** Sent with the approval: the hint of a foreign tool taken as its classification. */
  classification?: Classification;
}

export interface BatchFailure {
  key: string;
  failure: ApiFailure;
}

export interface BatchResult {
  approved: string[];
  failed: BatchFailure[];
  /** The BFF asked for a fresh MFA: the rest was not tried, because the confirmation would end the page. */
  stoppedForStepUp: boolean;
  /** Items that were not tried because of that. */
  skipped: string[];
}

/**
 * Approves one by one, in the order given. A failure of one item never stops the others, except a request for a fresh MFA:
 * the same answer would follow every other call, and the redirect to the IdP would lose the rest of the run.
 */
export async function approveSequentially(
  items: readonly BatchItem[],
  approve: (item: BatchItem) => Promise<void>,
  toFailure: (error: unknown) => ApiFailure,
  progress: (done: number, total: number) => void,
): Promise<BatchResult> {
  const result: BatchResult = { approved: [], failed: [], stoppedForStepUp: false, skipped: [] };
  progress(0, items.length);
  for (const [index, item] of items.entries()) {
    try {
      await approve(item);
      result.approved.push(item.key);
    } catch (error) {
      const failure = toFailure(error);
      if (failure.code === 'step_up_required') {
        result.stoppedForStepUp = true;
        result.skipped = items.slice(index).map((rest) => rest.key);
        progress(index, items.length);
        return result;
      }
      result.failed.push({ key: item.key, failure });
    }
    progress(index + 1, items.length);
  }
  return result;
}
