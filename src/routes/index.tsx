import { createFileRoute } from '@tanstack/react-router'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Label } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { TextField } from '@/components/ui/text-field'

export const Route = createFileRoute('/')({ component: Home })

type Status = {
  router: { voiceLine: boolean; msisdn: string }
  registered: boolean
  registrationStatus: string
  line: string
  call: { state: string; remote: string; direction: string; reason: string; statusCode: number }
  browserAudio: boolean
  autoAnswer: boolean
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!response.ok) throw new Error((await response.text()) || 'HTTP ' + response.status)
  return response.json() as Promise<T>
}

function Home() {
  const [status, setStatus] = useState<Status | null>(null)
  const [number, setNumber] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const peer = useRef<RTCPeerConnection | null>(null)
  const microphone = useRef<MediaStream | null>(null)
  const audio = useRef<HTMLAudioElement | null>(null)

  const refresh = useCallback(async () => {
    try { setStatus(await api<Status>('/api/status')) }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Status request failed') }
  }, [])

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => { if (!document.hidden) void refresh() }, 2000)
    return () => {
      clearInterval(timer)
      peer.current?.close()
      microphone.current?.getTracks().forEach((track) => track.stop())
      audio.current?.remove()
    }
  }, [refresh])

  async function connectAudio() {
    if (peer.current?.connectionState === 'connected') return
    peer.current?.close()
    microphone.current?.getTracks().forEach((track) => track.stop())
    microphone.current = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true }, video: false,
    })
    const connection = new RTCPeerConnection()
    peer.current = connection
    for (const track of microphone.current.getAudioTracks()) connection.addTrack(track, microphone.current)
    audio.current?.remove()
    const speaker = document.createElement('audio')
    speaker.autoplay = true
    speaker.setAttribute('playsinline', '')
    speaker.hidden = true
    document.body.append(speaker)
    audio.current = speaker
    connection.ontrack = (event) => {
      speaker.srcObject = event.streams[0] ?? new MediaStream([event.track])
      void speaker.play().catch(() => setMessage('Tap the page to enable speaker audio.'))
    }
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'failed' || connection.connectionState === 'disconnected') {
        setMessage('Audio connection lost. Connect browser audio again.')
      }
      void refresh()
    }
    await connection.setLocalDescription(await connection.createOffer())
    if (connection.iceGatheringState !== 'complete') {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Timed out gathering network candidates')), 15_000)
        connection.addEventListener('icegatheringstatechange', () => {
          if (connection.iceGatheringState === 'complete') { clearTimeout(timeout); resolve() }
        })
      })
    }
    const answer = await api<RTCSessionDescriptionInit>('/api/offer', {
      method: 'POST', body: JSON.stringify(connection.localDescription),
    })
    await connection.setRemoteDescription(answer)
    await refresh()
  }

  async function act(action: 'dial' | 'answer' | 'hangup') {
    setBusy(true)
    setMessage('')
    try {
      if (action !== 'hangup') await connectAudio()
      await api('/api/' + action, {
        method: 'POST',
        body: JSON.stringify(action === 'dial' ? { number } : {}),
      })
      await refresh()
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Call request failed') }
    finally { setBusy(false) }
  }

  const call = status?.call
  const idle = !call || call.state === 'idle'
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-8 px-5 py-10 sm:py-16">
      <header className="space-y-2">
        <p className="text-sm font-semibold uppercase tracking-widest text-primary">airfiber-web</p>
        <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Voice line</h1>
        <p className="text-muted-foreground">Call through your home JioFiber or AirFiber connection.</p>
      </header>
      <Card>
        <CardHeader title="Connection" description={status?.line || 'Checking the router and SIP line'} />
        <CardContent className="flex flex-wrap items-center gap-3">
          <Badge intent={status?.registered ? 'success' : 'warning'}>{status?.registered ? 'Registered' : 'Offline'}</Badge>
          <span className="text-sm text-muted-foreground">{status?.registrationStatus || 'Starting'}</span>
        </CardContent>
      </Card>
      <Card>
        <CardHeader title={idle ? 'Ready to dial' : call.state} description={idle ? 'Enter a number to place a call.' : call.remote} />
        <CardContent className="space-y-5">
          <TextField value={number} onChange={setNumber} isDisabled={!idle || busy}>
            <Label>Phone number</Label>
            <Input type="tel" autoComplete="tel" placeholder="Enter a phone number" />
          </TextField>
          <div className="flex flex-wrap gap-3">
            {idle ? <Button isDisabled={!status?.registered || busy || !number.trim()} onPress={() => void act('dial')}>Call</Button> : null}
            {call?.state === 'ringing' && call.direction === 'incoming' ? <Button isDisabled={busy} onPress={() => void act('answer')}>Answer</Button> : null}
            {!idle ? <Button intent="danger" isDisabled={busy} onPress={() => void act('hangup')}>Hang up</Button> : null}
            <Button intent="outline" isDisabled={!status?.registered || status.browserAudio || busy} onPress={() => void connectAudio().catch((error) => setMessage(String(error)))}>
              {status?.browserAudio ? 'Audio connected' : 'Connect browser audio'}
            </Button>
          </div>
          {message ? <p role="status" className="text-sm text-danger-subtle-foreground">{message}</p> : null}
        </CardContent>
      </Card>
      <p className="text-xs text-muted-foreground">The page needs microphone access and a secure connection for browser audio.</p>
    </main>
  )
}
