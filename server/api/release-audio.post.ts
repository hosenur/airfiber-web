import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'
import { tabTokenHeader } from '../lib/call'

export default defineHandler(async (event) => {
  const body = await event.req.json().catch(() => null) as { callId?: unknown } | null
  engine.releaseAudio(body?.callId, event.req.headers.get(tabTokenHeader))
  return { ok: true }
})
