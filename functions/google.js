import { MailError } from './private.js'
import { get } from '../src/gmail/client.ts'

const scope = 'https://www.googleapis.com/auth/gmail.readonly'
async function tokens(config, fields) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({ client_id: config.id, client_secret: config.secret, ...fields }),
  })
  const data = await response.json()
  if (!response.ok || !data.access_token) {
    if (data.error === 'invalid_grant') throw new MailError(409, 'expired')
    throw new MailError(503,'google_unavailable')
  }
  if (data.scope && !data.scope.split(' ').includes(scope)) throw new MailError(403,'missing_scope')
  return data
}

export async function exchange(config, code, origin) {
  if (typeof code !== 'string' || !code || code.length > 4096) throw new MailError(400,'bad_code')
  const data = await tokens(config, { code, redirect_uri: origin, grant_type:'authorization_code' })
  if (!data.refresh_token) throw new MailError(409, 'no_refresh')
  const profile = await get(data.access_token, 'profile?fields=emailAddress', AbortSignal.timeout(20000))
  if (!profile.emailAddress) throw new MailError(409,'no_profile')
  return { email: profile.emailAddress.toLowerCase(), refresh: data.refresh_token }
}

export async function access(config, inbox) {
  const result = await tokens(config, { refresh_token: inbox.refresh, grant_type:'refresh_token' })
  if (result.refresh_token) inbox.refresh = result.refresh_token
  return { email: inbox.email, token: result.access_token, expires: Date.now() + result.expires_in * 1000 }
}

export async function revokeGrant(token) {
  if (!token) return true
  try {
    const response = await fetch('https://oauth2.googleapis.com/revoke', {
      method:'POST', redirect:'error', signal: AbortSignal.timeout(10000),
      body:new URLSearchParams({token}),
    })
    return response.ok
  } catch { return false }
}
