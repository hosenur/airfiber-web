import { createFileRoute } from '@tanstack/react-router'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader } from '@/components/ui/card'

export const Route = createFileRoute('/')({ component: Home })

function Home() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-12">
      <p className="text-sm font-semibold uppercase tracking-widest text-primary">Jio web phone</p>
      <h1 className="text-4xl font-semibold tracking-tight">Your voice line in the browser</h1>
      <p className="max-w-xl text-lg text-muted-foreground">The Node.js rebuild is underway. Calling controls will appear here when the SIP and browser audio bridges are ready.</p>
      <Card>
        <CardHeader title="Line status" description="The SIP service is being rebuilt for Node.js." />
        <CardContent><Badge intent="warning">Calling unavailable</Badge></CardContent>
      </Card>
    </main>
  )
}
