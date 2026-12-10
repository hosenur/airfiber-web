import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { acquireAccount, RouterHttpError, routerInfo } from './provision'
import { RtcBridge } from './rtc'
import { recentCalls, recordCall, type HistoryEntry } from './history'
import { CallSession, isTabToken, type CallOwnership, type CallState } from './call'

const RECOVERY = {
  checkMs: 2000,
  heartbeatMs: 5000,
  unresponsiveMs: 30_000,
  registrationMs: 90_000,
  rejectedMs: 10_000,
  retryMs: 5000,
  refusedRetryMs: 30_000,
  maxRetryMs: 300_000,
  stopMs: 5000,
}

type SipBridge = ChildProcessWithoutNullStreams
const idleCall: CallState = { state: 'idle', remote: '', direction: '', reason: '', statusCode: 0 }

const dependencies = {
  routerInfo,
  acquireAccount,
  recordCall,
  env: process.env,
  launchBridge: () => spawn(process.env.SIP_BRIDGE_BIN || '/usr/local/bin/sip_bridge', { stdio: ['pipe', 'pipe', 'pipe'] }),
}

interface Status {
  router: { voiceLine: boolean; msisdn: string }
  registered: boolean
  registrationStatus: string
  line: string
  call: CallState & { id: string | null; ownership: CallOwnership }
  browserAudio: boolean
  autoAnswer: boolean
  history: HistoryEntry[]
}

export class Engine {
  private process: SipBridge | undefined
  private starting: Promise<void> | undefined
  private stopping: SipBridge | undefined
  private watchdog: ReturnType<typeof setInterval> | undefined
  private stopTimer: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private retryAt = 0
  private offlineAt: number | undefined
  private rejectedAt: number | undefined
  private lastStatusAt = 0
  private lastProbeAt = 0
  private stdout = ''
  private readonly session = new CallSession()
  private nextActionId = 1
  private pendingAction: { id: number; dialOwner?: string; finish: (error?: Error) => void } | undefined
  private currentCall: Pick<HistoryEntry, 'remote' | 'direction' | 'startedAt'> & { connectedAt?: number } | undefined
  private state: Omit<Status, 'browserAudio' | 'history' | 'call'> & { call: CallState } = {
    router: { voiceLine: false, msisdn: '' }, registered: false,
    registrationStatus: 'starting', line: '',
    call: idleCall,
    autoAnswer: false,
  }
  private readonly rtc = new RtcBridge((pcm) => {
    if (this.bridgeAvailable && this.session.allowsMicrophone(this.state.call.state)) {
      this.send({ type: 'mic', pcm: pcm.toString('base64') })
    }
  })

  constructor(private readonly recovery = RECOVERY, private readonly deps = dependencies) {}

  get status(): Status { return this.statusFor() }

  statusFor(token?: string | null): Status {
    const now = performance.now()
    this.expireOwner(now)
    this.session.renew(token, now)
    const remaining = Math.max(0, Math.ceil((this.retryAt - now) / 1000))
    const registrationStatus = this.retryAt ? `${this.state.registrationStatus}. ${remaining ? `Retrying in ${remaining}s` : 'Retrying shortly'}` : this.state.registrationStatus
    return { ...this.state, registrationStatus, call: { ...this.state.call, id: this.session.id, ownership: this.session.ownership(token) }, browserAudio: this.rtc.connected, history: recentCalls() }
  }
  private get bridgeAvailable() { return Boolean(this.process && !this.stopping) }
  get ready() { return this.bridgeAvailable && this.state.registered }

  async offerAudio(callId: unknown, sdp: string, token: unknown) {
    if (!isTabToken(token)) throw new Error('Missing browser tab token. Reload the dialer.')
    if (!this.bridgeAvailable || !this.session.matches(callId)) throw new Error('The call is no longer available')
    const now = performance.now()
    this.expireOwner(now)
    const unclaimed = this.session.ownership(token) === 'unclaimed'
    if (unclaimed && this.state.call.state !== 'active') throw new Error('The call has not been answered')
    this.session.claim(token, now)
    try {
      const answer = await this.rtc.offer(sdp)
      if (!this.bridgeAvailable || !this.session.matches(callId) || this.session.ownership(token) !== 'self') {
        throw new Error('The call ended during audio setup')
      }
      return answer
    } catch (error) {
      if (unclaimed) this.releaseAudio(callId, token)
      throw error
    }
  }

  releaseAudio(callId: unknown, token: unknown) {
    if (this.session.matches(callId) && this.session.release(token)) this.rtc.close()
  }

  private expireOwner(now: number) {
    if (!this.rtc.connected && !this.pendingAction && this.session.expire(now)) this.rtc.close()
  }

  start() {
    if (this.watchdog) return
    this.watchdog = setInterval(() => this.checkRegistration(), this.recovery.checkMs)
    this.watchdog.unref()
    this.checkRegistration()
  }

  stop() {
    clearInterval(this.watchdog)
    this.watchdog = undefined
    if (this.process) this.replaceBridge('SIP stopped')
  }

  private checkRegistration() {
    const now = performance.now()
    this.expireOwner(now)
    if (!this.process) {
      if (!this.starting && now >= this.retryAt) {
        this.retryAt = 0
        this.starting = this.connect().finally(() => { this.starting = undefined })
      }
      return
    }
    if (this.stopping) return
    if (now - this.lastStatusAt >= this.recovery.unresponsiveMs) {
      this.replaceBridge('SIP helper stopped responding')
      return
    }
    if (!this.session.id && !this.pendingAction && this.offlineAt !== undefined &&
      ((this.rejectedAt !== undefined && now - this.rejectedAt >= this.recovery.rejectedMs) ||
        now - this.offlineAt >= this.recovery.registrationMs)) {
      this.replaceBridge(this.rejectedAt === undefined ? 'SIP registration timed out' : 'SIP registration rejected')
      return
    }
    if (now - this.lastProbeAt >= this.recovery.heartbeatMs) {
      this.lastProbeAt = now
      this.send({ type: 'status' })
    }
  }

  private retry(message: string, cap = this.recovery.maxRetryMs) {
    const delay = Math.min(this.recovery.retryMs * 2 ** this.failures, cap)
    this.failures++
    this.retryAt = performance.now() + delay
    this.state.registrationStatus = message
    console.warn(`[sip] ${message}. Retrying in ${Math.ceil(delay / 1000)}s`)
  }

  private replaceBridge(message: string) {
    const child = this.process
    if (!child || this.stopping) return
    this.stopping = child
    this.markUnavailable(message)
    child.stdin.end()
    this.stopTimer = setTimeout(() => child.kill('SIGKILL'), this.recovery.stopMs)
    this.stopTimer.unref()
  }

  private async connect() {
    try {
      const { ROUTER_HOST: host, PUBLIC_IP: publicIp, DEVICE_NAME: deviceName = 'airfiber-web', AUTO_ANSWER } = this.deps.env
      if (!host || !publicIp) {
        this.retry('Set ROUTER_HOST and PUBLIC_IP')
        return
      }
      this.state.registrationStatus = 'contacting router'
      const infoRequest = this.deps.routerInfo(host).catch(() => undefined)
      const account = await this.deps.acquireAccount(host, deviceName)
      if (!this.watchdog) return
      this.state.router = { voiceLine: true, msisdn: account.msisdn }
      this.state.line = account.msisdn
      this.state.autoAnswer = AUTO_ANSWER === 'true'
      this.state.registrationStatus = 'starting SIP'
      const child = this.deps.launchBridge()
      this.process = child
      this.offlineAt = this.lastStatusAt = this.lastProbeAt = performance.now()
      this.rejectedAt = undefined
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        if (this.process === child && !this.stopping) this.receive(chunk)
      })
      child.stderr.on('data', () => { /* Native SIP logs may contain private headers. */ })
      child.stdin.on('error', () => { if (this.process === child) this.replaceBridge('SIP bridge connection lost') })
      child.once('error', () => {
        if (!child.pid) this.disconnected(child, 'SIP bridge could not start')
      })
      child.once('close', () => this.disconnected(child, 'SIP bridge exited'))
      this.send({ type: 'init', account, publicIp, autoAnswer: this.state.autoAnswer })
      void infoRequest.then((info) => {
        if (this.process === child && info?.voiceLine) this.state.router = info
      })
    } catch (error) {
      if (!this.watchdog) return
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code === 'ECONNREFUSED') {
        this.retry('Jio gateway refused the voice provisioning connection (port 8443)', this.recovery.refusedRetryMs)
      } else if (code === 'ABORT_ERR' || code === 'ETIMEDOUT' || (error as Error | null)?.name === 'TimeoutError') {
        this.retry('Jio gateway voice provisioning timed out (port 8443)')
      } else if (error instanceof RouterHttpError) {
        this.retry(`Jio gateway rejected voice provisioning (HTTP ${error.statusCode})`)
      } else {
        this.retry('Could not get SIP credentials from the router')
      }
    }
  }

  private disconnected(child: SipBridge, message: string) {
    if (this.process !== child) return
    clearTimeout(this.stopTimer)
    const reason = this.stopping ? this.state.registrationStatus : message
    this.process = undefined
    this.stopping = undefined
    this.stdout = ''
    this.markUnavailable(reason)
    if (this.watchdog) this.retry(reason)
  }

  private markUnavailable(message: string) {
    this.pendingAction?.finish(new Error(message))
    this.state.registered = false
    this.state.registrationStatus = message
    this.rtc.close()
    this.updateCall(idleCall)
  }

  private receive(chunk: string) {
    this.stdout += chunk
    if (this.stdout.length > 1_000_000) { this.replaceBridge('Invalid SIP bridge output'); return }
    let lineEnd: number
    while ((lineEnd = this.stdout.indexOf('\n')) !== -1) {
      const line = this.stdout.slice(0, lineEnd)
      this.stdout = this.stdout.slice(lineEnd + 1)
      try {
        const message = JSON.parse(line) as Record<string, unknown>
        if (message.type === 'status') {
          const wasRegistered = this.state.registered
          this.state.registered = Boolean(message.registered)
          this.state.registrationStatus = String(message.registrationStatus ?? '')
          const now = performance.now()
          this.lastStatusAt = now
          if (this.state.registered) {
            if (!wasRegistered) console.info('[sip] Line registered')
            this.offlineAt = this.rejectedAt = undefined
            this.failures = 0
          } else {
            if (wasRegistered) {
              const sipCode = typeof message.registrationCode === 'number' ? message.registrationCode : 0
              console.warn(`[sip] Registration lost${sipCode ? ` (SIP ${sipCode})` : ''}`)
            }
            this.offlineAt ??= now
            if (message.registrationCode === 401 || message.registrationCode === 403 || message.registrationCode === 407) {
              this.rejectedAt ??= now
            } else {
              this.rejectedAt = undefined
            }
          }
          this.updateCall(message.call as CallState)
        } else if (message.type === 'action' && message.id === this.pendingAction?.id) {
          this.pendingAction?.finish(typeof message.error === 'string' ? new Error(message.error) : undefined)
        } else if (message.type === 'audio' && typeof message.pcm === 'string') {
          if (this.session.matches(this.session.id)) this.rtc.receiveSpeaker(Buffer.from(message.pcm, 'base64'))
        } else if (message.type === 'error') {
          this.state.registrationStatus = String(message.message ?? 'SIP error')
        }
      } catch { /* Discard malformed native output. */ }
    }
  }

  private updateCall(call: CallState) {
    this.state.call = call
    const previousId = this.session.id
    this.session.update(call.state)
    if (!previousId && this.session.id && call.direction === 'outgoing' && this.pendingAction?.dialOwner) {
      this.session.claim(this.pendingAction.dialOwner, performance.now())
    }
    if (previousId && !this.session.id) this.rtc.close()
    const now = Date.now()
    if (call.state === 'idle') {
      const current = this.currentCall
      this.currentCall = undefined
      if (!current) return
      const { connectedAt, ...entry } = current
      this.deps.recordCall({
        ...entry,
        id: crypto.randomUUID(),
        outcome: connectedAt ? 'completed' : current.direction === 'incoming' ? 'missed' : 'unanswered',
        duration: connectedAt ? Math.floor((now - connectedAt) / 1000) : null,
      })
      return
    }
    if (!this.currentCall && (call.direction === 'incoming' || call.direction === 'outgoing')) {
      this.currentCall = { remote: call.remote, direction: call.direction, startedAt: now }
    }
    if (this.currentCall) {
      this.currentCall.remote ||= call.remote
      if (call.state === 'active') this.currentCall.connectedAt ??= now
    }
  }

  private send(command: object) {
    if (!this.process?.stdin.writable) return
    this.process.stdin.write(`${JSON.stringify(command)}\n`)
  }

  async action(type: 'dial' | 'answer' | 'hangup', { number, callId, token }: { number?: string; callId?: unknown; token: unknown }) {
    if (!isTabToken(token)) throw new Error('Missing browser tab token. Reload the dialer.')
    if (!this.bridgeAvailable) throw new Error('SIP helper is offline')
    const now = performance.now()
    this.expireOwner(now)
    if (this.pendingAction) throw new Error('Another call action is in progress')
    if (type === 'dial') {
      if (!this.ready) throw new Error('SIP line is not registered')
      if (this.session.id) throw new Error('Another call is in progress')
    } else if (!this.session.matches(callId)) {
      throw new Error('The call is no longer available')
    }
    const ownership = this.session.ownership(token)
    if (ownership === 'other') throw new Error('Call active in another window or device')
    if (type === 'answer') {
      if (this.state.call.direction !== 'incoming' || this.state.call.state !== 'ringing') throw new Error('No incoming call is ringing')
      this.session.claim(token, now)
    }
    if (type === 'hangup') {
      this.session.ending = true
      this.rtc.close()
    }
    const id = this.nextActionId++
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.pendingAction?.finish(new Error('The phone did not respond')), 4000)
      this.pendingAction = { id, dialOwner: type === 'dial' ? token : undefined, finish: (error) => {
        clearTimeout(timer)
        this.pendingAction = undefined
        if (error) {
          if (type === 'hangup') this.session.ending = false
          if (type === 'answer' && ownership === 'unclaimed') this.releaseAudio(callId, token)
          reject(error)
        } else resolve()
      } }
      this.send({ type, id, ...(number ? { number } : {}) })
    })
    return this.statusFor(token)
  }
}

export const engine = new Engine()
