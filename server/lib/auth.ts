import { createHash, timingSafeEqual } from 'node:crypto'

function equal(left: string, right: string) {
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest())
}

export function authenticationError(request: Request): Response | undefined {
  const expectedUser = process.env.WEB_USER
  const expectedPassword = process.env.WEB_PASSWORD
  if (!expectedUser || !expectedPassword) return new Response('Set WEB_USER and WEB_PASSWORD', { status: 503 })
  const header = request.headers.get('authorization') ?? ''
  if (header.startsWith('Basic ')) {
    try {
      const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
      const separator = decoded.indexOf(':')
      if (separator !== -1 && equal(decoded.slice(0, separator), expectedUser) && equal(decoded.slice(separator + 1), expectedPassword)) return
    } catch { /* Reject malformed Basic headers. */ }
  }
  return new Response('Authentication required', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="airfiber-web"' },
  })
}
