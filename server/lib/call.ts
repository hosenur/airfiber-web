export interface CallState {
  state: string
  remote: string
  direction: string
  reason: string
  statusCode: number
}

export type CallOwnership = 'unclaimed' | 'self' | 'other'

export const tabTokenHeader = 'X-AirFiber-Tab'
const ownerTimeoutMs = 30_000

export function isTabToken(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value)
}

export class CallSession {
  id: string | null = null
  ending = false
  private owner?: { token: string; expiresAt: number }

  update(state: string) {
    if (state === 'idle') {
      this.id = null
      this.ending = false
      this.owner = undefined
    } else {
      this.id ??= crypto.randomUUID()
    }
  }

  matches(id: unknown) { return this.id !== null && id === this.id && !this.ending }
  allowsMicrophone(state: string) { return this.matches(this.id) && state === 'active' }

  ownership(token: unknown): CallOwnership {
    if (!this.owner) return 'unclaimed'
    return this.owner.token === token ? 'self' : 'other'
  }

  claim(token: string, now: number) {
    if (this.ownership(token) === 'other') throw new Error('Call active in another window or device')
    this.owner = { token, expiresAt: now + ownerTimeoutMs }
  }

  renew(token: unknown, now: number) {
    if (this.owner && this.owner.token === token) this.owner.expiresAt = now + ownerTimeoutMs
  }

  release(token: unknown) {
    if (this.ownership(token) !== 'self') return false
    this.owner = undefined
    return true
  }

  expire(now: number) {
    if (!this.owner || now < this.owner.expiresAt) return false
    this.owner = undefined
    return true
  }
}
