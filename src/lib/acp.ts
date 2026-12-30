import type { Context } from '@deepseek-ai/cordis'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** ACP can record both kinds as ordinary user events without an Inbox claim. */
export function isAcpWakeOrSteer(source: unknown): boolean {
  return isRecord(source) && (source.acpWake !== undefined || source.acpSteer === true)
}

/** A historical profile warrants a warning if the current owner cannot be queried. */
export function hasAcpProfile(source: unknown): boolean {
  return isRecord(source) && typeof source.acpProfile === 'string' && source.acpProfile.trim() !== ''
}

// Both @miorin/dsh-acp-agents companion services are optional. Check their capabilities
// at the point of use so loading or unloading the other plugin needs no re-registration.
export function acpOwnership(ctx: Pick<Context, 'get'>, sessionId: string): boolean | undefined {
  const sessions: unknown = typeof ctx.get === 'function' ? ctx.get('acpSessions') : undefined
  if (!isRecord(sessions) || typeof sessions.isAcpOwned !== 'function') return undefined
  const owned: unknown = sessions.isAcpOwned(sessionId)
  return typeof owned === 'boolean' ? owned : undefined
}

/** Older ACP clients cannot report the effective blank-session selection. */
export function heroMayUseAcp(ctx: Pick<Context, 'get'>): boolean {
  const active: unknown = typeof ctx.get === 'function' ? ctx.get('acpActiveSession') : undefined
  if (!isRecord(active)) return false
  if (typeof active.getHeroTarget !== 'function') return true
  const target: unknown = active.getHeroTarget()
  return !isRecord(target) || target.kind !== 'native'
}
