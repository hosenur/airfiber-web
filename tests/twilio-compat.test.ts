import { expect, test } from 'bun:test'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import twilio from 'twilio'
import type { MediaStreamOutgoingMessage } from '@airfiber/protocol'
import { GatewayEngine } from '../apps/sip-gateway/src/engine'
import { createGatewayServer } from '../apps/sip-gateway/src/server'
import { createVoiceApiServer } from '../apps/voice-api/src/server'
import { parseTwiml } from '../apps/voice-api/src/twiml'

const fixture = fileURLToPath(new URL('./fixtures/recovery-bridge.cjs', import.meta.url))
const accountSid = 'AC_TEST_LOCAL'
const authToken = 'secret-twilio-token'

async function until(check: () => boolean, label: string, timeoutMs = 4000) {
  const deadline = performance.now() + timeoutMs
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${label}`)
    await Bun.sleep(10)
  }
}

function createStack(opts: { mode?: string; inboundWebhookUrl?: string } = {}) {
  const bridges: ChildProcessWithoutNullStreams[] = []
  const engine = new GatewayEngine(
    {
      checkMs: 25,
      heartbeatMs: 50,
      stopMs: 100,
      unresponsiveMs: 1000,
      registrationMs: 1000,
      rejectedMs: 200,
      retryMs: 50,
      refusedRetryMs: 80,
      maxRetryMs: 120,
    },
    {
      env: { ROUTER_HOST: 'fixture', PUBLIC_IP: '127.0.0.1' },
      routerInfo: async () => ({ voiceLine: true, msisdn: '911234567890' }),
      acquireAccount: async () => ({
        username: '+911234567890@ims.example',
        password: 'fixture-password',
        realm: 'ims.example',
        homeDomain: 'ims.example',
        msisdn: '911234567890',
        virtualMac: '00:00:00:00:00:01',
        instanceUuid: '00000000-0000-1000-8000-000000000001',
        proxyHost: 'fixture',
      }),
      launchBridge: () => {
        const bridge = spawn(process.execPath, [fixture, opts.mode ?? 'healthy'], { stdio: ['pipe', 'pipe', 'pipe'] })
        bridges.push(bridge)
        return bridge
      },
      recordCall: () => {},
      recentCalls: () => [],
    },
  )
  engine.start()
  const gateway = createGatewayServer(engine, { port: 0, secret: 'gw-secret' })
  const voiceApi = createVoiceApiServer({
    port: 0,
    gatewayUrl: gateway.url,
    gatewaySecret: 'gw-secret',
    apiToken: authToken,
    accountSid,
    inboundWebhookUrl: opts.inboundWebhookUrl,
    inboundWebhookFormat: 'twilio',
    dbPath: ':memory:',
  })
  return {
    engine,
    bridges,
    gateway,
    voiceApi,
    stop() {
      voiceApi.stop()
      gateway.stop()
      engine.stop()
    },
  }
}

test('parseTwiml translates TwiML XML verbs in document order', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <Response>
    <Play loop="2">http://192.168.1.10/intro.wav</Play>
    <Gather numDigits="1" timeout="5" action="http://192.168.1.10/menu">
      <Play>http://192.168.1.10/prompt.wav</Play>
    </Gather>
    <Connect>
      <Stream url="ws://192.168.1.10:3000/stream">
        <Parameter name="agentId" value="ag_123" />
      </Stream>
    </Connect>
    <Pause length="3" />
    <Hangup />
  </Response>`

  expect(parseTwiml(xml)).toEqual([
    { action: 'play', url: 'http://192.168.1.10/intro.wav', loop: 2 },
    {
      action: 'gather',
      actionUrl: 'http://192.168.1.10/menu',
      numDigits: 1,
      timeoutSeconds: 5,
      play: { url: 'http://192.168.1.10/prompt.wav' },
    },
    {
      action: 'stream',
      url: 'ws://192.168.1.10:3000/stream',
      encoding: 'mulaw_8000',
      parameters: { agentId: 'ag_123' },
    },
    { action: 'pause', seconds: 3 },
    { action: 'hangup' },
  ])
})

test('stock Twilio SDK creates, lists, and hangs up calls, streams TwiML, and handles a busy line', async () => {
  let startEvent: Extract<MediaStreamOutgoingMessage, { event: 'start' }> | undefined

  const mockApp = Bun.serve({
    port: 0,
    fetch(req, server): Response | undefined {
      if (new URL(req.url).pathname === '/stream') {
        if (server.upgrade(req)) return undefined
      }
      return new Response('Not found', { status: 404 })
    },
    websocket: {
      message(_ws, raw) {
        if (typeof raw !== 'string') return
        const msg = JSON.parse(raw) as MediaStreamOutgoingMessage
        if (msg.event === 'start') startEvent = msg
      },
    },
  })

  const stack = createStack()
  try {
    await until(() => stack.engine.ready, 'gateway SIP ready')
    const client = twilio(accountSid, authToken)
    client.api.baseUrl = stack.voiceApi.url
    const unauth = twilio(accountSid, 'wrong')
    unauth.api.baseUrl = stack.voiceApi.url
    await expect(unauth.calls.list({ limit: 1 })).rejects.toMatchObject({ status: 401 })

    const call = await client.calls.create({
      to: '+919876543210',
      from: '+911234567890',
      twiml: `<Response><Connect><Stream url="ws://127.0.0.1:${mockApp.port}/stream"><Parameter name="voice" value="test"/></Stream></Connect></Response>`,
    })
    expect(call.sid.startsWith('CA')).toBe(true)
    expect(call.accountSid).toBe(accountSid)
    expect(call.direction).toBe('outbound-api')

    await until(() => Boolean(startEvent), 'Twilio Media Stream start event')
    expect(startEvent?.streamSid.startsWith('MZ')).toBe(true)
    expect(startEvent?.start).toMatchObject({
      callSid: call.sid,
      accountSid,
      customParameters: { voice: 'test' },
      mediaFormat: { encoding: 'mulaw_8000', sampleRate: 8000, channels: 1 },
    })

    await expect(client.calls.create({
      to: '+919876543211', from: '+911234567890', twiml: '<Response><Hangup/></Response>',
    })).rejects.toMatchObject({ status: 409, code: 21220 })

    const calls = await client.calls.list({ limit: 1 })
    expect(calls[0]?.sid).toBe(call.sid)

    const ended = await client.calls(call.sid).update({ status: 'completed' })
    expect(ended.status).toBe('completed')
  } finally {
    stack.stop()
    mockApp.stop(true)
  }
})

test('inbound Twilio-format webhook receives form-encoded CallSid/From/To and executes returned TwiML XML', async () => {
  let receivedForm: Record<string, string> | undefined
  let streamConnected = false

  const mockApp = Bun.serve({
    port: 0,
    async fetch(req, server): Promise<Response | undefined> {
      const url = new URL(req.url)
      if (url.pathname === '/stream') {
        if (server.upgrade(req)) return undefined
      }
      if (url.pathname === '/twiml-inbound') {
        const params = new URLSearchParams(await req.text())
        receivedForm = Object.fromEntries(params.entries())
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="ws://127.0.0.1:${server.port}/stream" encoding="pcm_16000"/></Connect></Response>`,
          { headers: { 'Content-Type': 'text/xml' } },
        )
      }
      return new Response('Not found', { status: 404 })
    },
    websocket: {
      message(_ws, raw) {
        if (typeof raw !== 'string') return
        const msg = JSON.parse(raw) as MediaStreamOutgoingMessage
        if (msg.event === 'start' && msg.start.mediaFormat.encoding === 'pcm_16000') {
          streamConnected = true
        }
      },
    },
  })

  const stack = createStack({
    mode: 'incoming',
    inboundWebhookUrl: `http://127.0.0.1:${mockApp.port}/twiml-inbound`,
  })
  try {
    await until(() => stack.engine.ready, 'gateway SIP ready')
    await Bun.sleep(80)
    stack.bridges[0].kill('SIGUSR1')

    await until(() => Boolean(receivedForm), 'inbound Twilio form webhook received')
    expect(receivedForm).toMatchObject({
      AccountSid: accountSid,
      From: '09876543210',
      Direction: 'inbound',
      CallStatus: 'ringing',
    })
    expect(receivedForm?.CallSid.startsWith('CA')).toBe(true)

    await until(() => streamConnected, 'TwiML XML stream connected')
  } finally {
    stack.stop()
    mockApp.stop(true)
  }
})
