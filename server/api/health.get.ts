import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'

export default defineHandler(() => {
  engine.start()
  return { ok: true, sipReady: engine.ready }
})
