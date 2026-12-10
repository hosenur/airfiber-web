import { defineHandler } from 'nitro/h3'
import { engine } from '../lib/engine'

export default defineHandler(() => ({ ok: true, sipReady: engine.ready }))
