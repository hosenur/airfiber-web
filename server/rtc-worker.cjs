const readline = require('node:readline')
const wrtc = require('@roamhq/wrtc')

let peer
let sink
let track
let timer
let playback = Buffer.alloc(0)
let microphone = Buffer.alloc(0)

function emit(message) { process.stdout.write(`${JSON.stringify(message)}\n`) }

function close() {
  if (timer) clearInterval(timer)
  timer = undefined
  if (sink) sink.stop()
  sink = undefined
  if (track) track.stop()
  track = undefined
  if (peer) peer.close()
  peer = undefined
  playback = Buffer.alloc(0)
  microphone = Buffer.alloc(0)
  emit({ type: 'connection', connected: false })
}

function receiveMicrophone(data) {
  const channels = data.channelCount || 1
  const ratio = data.sampleRate / 8000
  const frames = data.numberOfFrames || data.samples.length / channels
  const output = Buffer.alloc(Math.ceil(frames / ratio) * 2)
  let count = 0
  for (let frame = 0; frame < frames; frame += ratio) {
    const index = Math.min(frames - 1, Math.floor(frame)) * channels
    let value = 0
    for (let channel = 0; channel < channels; channel++) value += data.samples[index + channel]
    output.writeInt16LE(Math.round(value / channels), count++ * 2)
  }
  microphone = Buffer.concat([microphone, output.subarray(0, count * 2)])
  while (microphone.length >= 320) {
    emit({ type: 'microphone', pcm: microphone.subarray(0, 320).toString('base64') })
    microphone = microphone.subarray(320)
  }
}

function tick(source) {
  const chunk = playback.subarray(0, 160)
  playback = playback.subarray(chunk.length)
  const padded = Buffer.alloc(160)
  chunk.copy(padded)
  const samples = new Int16Array(80)
  for (let i = 0; i < 80; i++) samples[i] = padded.readInt16LE(i * 2)
  source.onData({ samples, sampleRate: 8000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 80 })
}

async function offer(id, sdp) {
  close()
  peer = new wrtc.RTCPeerConnection({ iceServers: [] })
  const connection = peer
  const source = new wrtc.nonstandard.RTCAudioSource()
  track = source.createTrack()
  peer.addTrack(track)
  peer.ontrack = (event) => {
    if (event.track.kind !== 'audio') return
    if (sink) sink.stop()
    sink = new wrtc.nonstandard.RTCAudioSink(event.track)
    sink.ondata = receiveMicrophone
  }
  connection.onconnectionstatechange = () => emit({ type: 'connection', connected: connection.connectionState === 'connected' })
  await peer.setRemoteDescription(new wrtc.RTCSessionDescription({ type: 'offer', sdp }))
  await peer.setLocalDescription(await peer.createAnswer())
  if (peer.iceGatheringState !== 'complete') {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('ICE gathering timed out')), 15_000)
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === 'complete') { clearTimeout(timeout); resolve() }
      }
    })
  }
  timer = setInterval(() => tick(source), 10)
  emit({ type: 'answer', id, sdp: peer.localDescription.sdp })
}

const input = readline.createInterface({ input: process.stdin })
input.on('line', (line) => {
  try {
    const message = JSON.parse(line)
    if (message.type === 'close') close()
    else if (message.type === 'speaker' && typeof message.pcm === 'string') {
      const pcm = Buffer.from(message.pcm, 'base64')
      if (pcm.length === 320 && playback.length < 16000) playback = Buffer.concat([playback, pcm])
    } else if (message.type === 'offer' && typeof message.id === 'number' && typeof message.sdp === 'string') {
      offer(message.id, message.sdp).catch((error) => emit({ type: 'error', id: message.id, message: error.message }))
    }
  } catch { /* Ignore malformed parent commands. */ }
})
input.on('close', () => { close(); process.exit(0) })
