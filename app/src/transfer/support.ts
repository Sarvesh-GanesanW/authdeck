/** Where file transfer runs and when it is offered. Pure. */
import type { AppRuntime } from '../platform/adapters';
import { type AgentInfo, FILE_TRANSFER_FEATURE } from '../protocol';

/**
 * Only a phone build with the native module moves files: never the computer deck (it runs on the
 * computer itself) or the browser. The screenshot build stands a fake module in on any runtime.
 */
export function transfersCanRun(runtime: AppRuntime, hasNativeModule: boolean, screenshotBuild: boolean): boolean {
  return hasNativeModule && (screenshotBuild || runtime === 'native');
}

/** Send files and the transfer settings show for the active computer when its agent lists the feature. */
export function transferOfferedFor(runsHere: boolean, agent: AgentInfo | null, activeId: string | null): boolean {
  return runsHere && agent !== null && agent.agentId === activeId && (agent.features?.includes(FILE_TRANSFER_FEATURE) ?? false);
}
