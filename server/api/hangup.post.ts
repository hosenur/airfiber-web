import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'
import { tabTokenHeader } from '../lib/call'

export default defineHandler(async (event) => {
  const body = await event.req.json().catch(() => null) as { callId?: unknown } | null
  try { return await engine.action('hangup', { callId: body?.callId, token: event.req.headers.get(tabTokenHeader) }) }
  catch (error) { return new Response((error as Error).message, { status: 409 }) }
})
