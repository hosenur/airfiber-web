import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { acquireAccount, routerInfo } from './provision'
import { RtcBridge } from './rtc'

interface CallState {
  state: string
  remote: string
  direction: string
  reason: string
  statusCode: number
}

interface Status {
  router: { voiceLine: boolean; msisdn: string }
  registered: boolean
  registrationStatus: string
  line: string
  call: CallState
  browserAudio: boolean
  autoAnswer: boolean
}

class Engine {
  private process: ChildProcessWithoutNullStreams | undefined
  private starting: Promise<void> | undefined
  private retryAt = 0
  private stdout = ''
  private state: Omit<Status, 'browserAudio'> = {
    router: { voiceLine: false, msisdn: '' }, registered: false,
    registrationStatus: 'starting', line: '',
    call: { state: 'idle', remote: '', direction: '', reason: '', statusCode: 0 },
    autoAnswer: false,
  }
  readonly rtc = new RtcBridge((pcm) => this.send({ type: 'mic', pcm: pcm.toString('base64') }))

  get status(): Status { return { ...this.state, browserAudio: this.rtc.connected } }
  get ready() { return Boolean(this.process && this.state.registered) }

  start() {
    if (this.process || this.starting || Date.now() < this.retryAt) return
    this.starting = this.connect().finally(() => { this.starting = undefined })
  }

  private async connect() {
    try {
      const host = process.env.ROUTER_HOST
      const publicIp = process.env.PUBLIC_IP
      const deviceName = process.env.DEVICE_NAME || 'airfiber-web'
      if (!host || !publicIp) throw new Error('Set ROUTER_HOST and PUBLIC_IP')
      this.state.registrationStatus = 'contacting router'
      this.state.router = await routerInfo(host)
      const account = await acquireAccount(host, deviceName)
      this.state.line = account.msisdn
      this.state.autoAnswer = process.env.AUTO_ANSWER === 'true'
      this.state.registrationStatus = 'starting SIP'
      const binary = process.env.SIP_BRIDGE_BIN || '/usr/local/bin/sip_bridge'
      const child = spawn(binary, { stdio: ['pipe', 'pipe', 'pipe'] })
      this.process = child
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => this.receive(chunk))
      child.stderr.on('data', () => { /* Native SIP logs may contain private headers. */ })
      child.on('error', () => this.disconnected('SIP bridge could not start'))
      child.on('exit', () => this.disconnected('SIP bridge exited'))
      this.send({ type: 'init', account, publicIp, autoAnswer: this.state.autoAnswer })
    } catch (error) {
      this.state.registrationStatus = error instanceof Error ? error.message : 'Router provisioning failed'
      this.retryAt = Date.now() + 30_000
    }
  }

  private disconnected(message: string) {
    this.process = undefined
    this.state.registered = false
    this.state.registrationStatus = message
    this.retryAt = Date.now() + 30_000
    void this.rtc.close()
  }

  private receive(chunk: string) {
    this.stdout += chunk
    if (this.stdout.length > 1_000_000) { this.process?.kill(); return }
    let lineEnd: number
    while ((lineEnd = this.stdout.indexOf('\n')) !== -1) {
      const line = this.stdout.slice(0, lineEnd)
      this.stdout = this.stdout.slice(lineEnd + 1)
      try {
        const message = JSON.parse(line) as Record<string, unknown>
        if (message.type === 'status') {
          this.state.registered = Boolean(message.registered)
          this.state.registrationStatus = String(message.registrationStatus ?? '')
          this.state.call = message.call as CallState
        } else if (message.type === 'audio' && typeof message.pcm === 'string') {
          this.rtc.receiveSpeaker(Buffer.from(message.pcm, 'base64'))
        } else if (message.type === 'error') {
          this.state.registrationStatus = String(message.message ?? 'SIP error')
        }
      } catch { /* Discard malformed native output. */ }
    }
  }

  private send(command: object) {
    if (!this.process?.stdin.writable) return
    this.process.stdin.write(`${JSON.stringify(command)}\n`)
  }

  action(type: 'dial' | 'answer' | 'hangup', number?: string) {
    if (!this.process) throw new Error('SIP engine is not ready')
    this.send({ type, ...(number ? { number } : {}) })
  }
}

export const engine = new Engine()
