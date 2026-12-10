const readline = require('node:readline')

const mode = process.argv[2]
let code = 0
let state = 'idle'
let respond = true
let direction = ''

function send(message) { process.stdout.write(JSON.stringify(message) + '\n') }
function status() {
  send({ type: 'status', registered: code === 200, registrationCode: code, registrationStatus: `SIP ${code}`,
    call: { state, remote: '', direction, reason: '', statusCode: 0 } })
}

process.on('SIGUSR1', () => {
  if (mode === 'temporary') {
    code = 503
    status()
    setTimeout(() => { code = 200; status() }, 220)
  } else if (mode === 'during-call') {
    state = 'active'
    direction = 'incoming'
    code = 403
    status()
  } else if (mode === 'incoming') {
    state = 'ringing'
    direction = 'incoming'
    status()
  } else if (mode === 'unresponsive') {
    respond = false
    process.stdin.pause()
  } else if (mode === 'crash') {
    process.exit(1)
  }
})

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.type === 'init') {
    code = mode === 'rejected' && msg.account.password === 'old-fixture' ? 403 : mode === 'no-registration' ? 0 : 200
    status()
  } else if (msg.type === 'status' && respond) status()
  else if (['dial', 'answer', 'hangup'].includes(msg.type)) {
    if (msg.type === 'dial') direction = 'outgoing'
    if (msg.type === 'hangup') direction = ''
    state = msg.type === 'hangup' ? 'idle' : 'active'
    status()
    send({ type: 'action', id: msg.id })
  }
})
