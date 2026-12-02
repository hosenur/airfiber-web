import { defineHandler } from 'nitro/h3'
import { authenticationError } from '../lib/auth'
import { engine } from '../lib/engine'

export default defineHandler(async (event) => {
  const authError = authenticationError(event.req)
  if (authError) return authError
  if (!engine.ready) return new Response('SIP line is not registered', { status: 503 })
  const body = await event.req.json().catch(() => null) as { type?: unknown; sdp?: unknown } | null
  if (body?.type !== 'offer' || typeof body.sdp !== 'string' || body.sdp.length > 100_000)
    return new Response('Expected a WebRTC SDP offer', { status: 400 })
  try { return await engine.rtc.offer(body.sdp) }
  catch { return new Response('Could not connect browser audio', { status: 500 }) }
})
