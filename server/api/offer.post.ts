import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'
import { tabTokenHeader } from '../lib/call'

export default defineHandler(async (event) => {
  const body = await event.req.json().catch(() => null) as { type?: unknown; sdp?: unknown; callId?: unknown } | null
  if (body?.type !== 'offer' || typeof body.sdp !== 'string' || body.sdp.length > 100_000)
    return new Response('Expected a WebRTC SDP offer', { status: 400 })
  try { return await engine.offerAudio(body.callId, body.sdp, event.req.headers.get(tabTokenHeader)) }
  catch (error) { return new Response((error as Error).message, { status: 409 }) }
})
