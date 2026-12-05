/**
 * Show / hide agent visual indicator on a tab via content-script messaging,
 * with per-run reference counting so finishing one run never hides another actor's indicator.
 */

const indicatedTabs = new Set<number>()
const tabRunOwners = new Map<number, Set<string>>()

export function getIndicatedTabIds(): number[] {
  return [...indicatedTabs]
}

export async function showAgentIndicator(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ba.indicator.show' })
    indicatedTabs.add(tabId)
  } catch {
    // Content script may be unavailable (chrome://, PDF, etc.)
  }
}

export async function acquireAgentIndicator(tabId: number, runId: string): Promise<void> {
  const owners = tabRunOwners.get(tabId) ?? new Set()
  owners.add(runId)
  tabRunOwners.set(tabId, owners)
  await showAgentIndicator(tabId)
}

export async function hideAgentIndicator(tabId: number): Promise<void> {
  indicatedTabs.delete(tabId)
  tabRunOwners.delete(tabId)
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ba.indicator.hide' })
  } catch {
    // Tab gone or no content script
  }
}

export async function releaseRunIndicators(runId: string): Promise<void> {
  const toHide: number[] = []
  for (const [tabId, owners] of [...tabRunOwners.entries()]) {
    if (!owners.has(runId)) continue
    owners.delete(runId)
    if (owners.size === 0) {
      tabRunOwners.delete(tabId)
      toHide.push(tabId)
    }
  }
  await Promise.all(toHide.map((tabId) => hideAgentIndicator(tabId)))
}

export async function hideAllAgentIndicators(): Promise<void> {
  const tabIds = getIndicatedTabIds()
  await Promise.all(tabIds.map((tabId) => hideAgentIndicator(tabId)))
  indicatedTabs.clear()
  tabRunOwners.clear()
}

/** Test helper */
export function resetIndicatorsForTests(): void {
  indicatedTabs.clear()
  tabRunOwners.clear()
}
