import { decodeHTML } from 'entities'
import { classifyLocally, matchContacts, parseTransfer, parseTuition, type Transfer } from './analysis'
import type { Person } from '../data'

export const gmailClientId: string = import.meta.env.VITE_GMAIL_CLIENT_ID || ''
const scope = 'https://www.googleapis.com/auth/gmail.readonly'
type Token = { access_token: string; expires_in: number; scope: string; error?: string }
type Identity = {
  initCodeClient(options: {
    client_id:string; scope:string; ux_mode:'popup'; include_granted_scopes:false; select_account:true
    callback(result:{code?:string}):void; error_callback():void
  }): { requestCode():void }
  initTokenClient(options: {
    client_id: string; scope: string; include_granted_scopes: boolean
    callback(response: Token): void; error_callback(): void
  }): { requestAccessToken(options: { prompt: string }): void }
  revoke(token: string, cb: (result: {success: boolean}) => void): void
}
const identity = () => (window as Window & { google?: { accounts?: { oauth2?: Identity } } }).google?.accounts?.oauth2
let loading: Promise<void> | undefined
export function loadIdentity() {
  if (identity()) return Promise.resolve()
  if (!loading) loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => { loading = undefined; script.remove(); reject(new Error('Google sign-in could not load.')) }
    document.head.append(script)
  })
  return loading
}

export type Connection = { token: string; email: string; expires: number; uid?:string; savedId?:string; expired?:boolean }
export type AccountSettings = {
  uid: string
  connections: Connection[]
  onChange: (update: (current: Connection[]) => Connection[]) => void
}
export function requestOfflineCode(clientId:string) {
  return new Promise<string>((resolve,reject) => {
    const google = identity()
    const fail = () => reject(new Error('Google sign-in was cancelled or blocked.'))
    if (!google || !clientId) return fail()
    google.initCodeClient({
      client_id:clientId, scope, ux_mode:'popup', include_granted_scopes:false, select_account:true,
      callback: response => response.code ? resolve(response.code) : fail(), error_callback:fail,
    }).requestCode()
  })
}

export function authorize(signal: AbortSignal): Promise<Connection> {
  return new Promise<Token>((resolve, reject) => {
    const google = identity()
    if (!google || !gmailClientId) return reject(new Error('Google sign-in is unavailable.'))
    google.initTokenClient({
      client_id: gmailClientId, scope, include_granted_scopes: false,
      callback: response => {
        if (response.error || !response.access_token || !response.scope?.split(' ').includes(scope)) {
          reject(new Error('Read-only Gmail access was not granted.'))
        } else resolve(response)
      },
      error_callback: () => reject(new Error('Google sign-in closed or was blocked. Allow pop-ups and retry.')),
    }).requestAccessToken({ prompt: 'select_account' })
  }).then(async response => {
    signal.throwIfAborted()
    const token = response.access_token
    const { emailAddress } = await get<{ emailAddress: string }>(token, 'profile?fields=emailAddress', signal)
    if (!emailAddress) throw new Error('Could not identify that Gmail account.')
    return { token, email: emailAddress, expires: Date.now() + Number(response.expires_in) * 1000 }
  })
}

export function revoke(connection: Connection) {
  return new Promise<boolean>(resolve => {
    const google = identity()
    if (!google) return resolve(false)
    google.revoke(connection.token, result => resolve(result.success))
    window.setTimeout(() => resolve(false), 8000)
  })
}

export class Expired extends Error {}
class Retryable extends Error {
  constructor(readonly retryAfter: number) { super('Gmail is temporarily busy.') }
}

function pause(ms: number, signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      resolve()
    }, ms)
    function cancel() { clearTimeout(timer); reject(signal.reason) }
    signal.addEventListener('abort', cancel, {once: true})
  })
}

async function request<T>(token: string, path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/' + path, {
    headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  })
  if (response.status === 401) throw new Expired('Gmail access expired. Connect again to refresh.')
  if (response.status === 403 || response.status === 429 || response.status >= 500) {
    const reason = response.status === 403 ? await response.json().catch(() => null) : null
    if (response.status !== 403 || reason?.error?.errors?.some((e: { reason: string }) =>
        ['userRateLimitExceeded', 'rateLimitExceeded', 'quotaExceeded'].includes(e.reason)) ||
        /rate limit|quota exceeded/i.test(reason?.error?.message || '')) {
      throw new Retryable(Number(response.headers.get('Retry-After')) * 1000 || 0)
    }
  }
  if (!response.ok) throw new Error('Could not read Gmail. Check access and retry in a few minutes.')
  return response.json()
}

export async function get<T>(token: string, path: string, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await request<T>(token, path, signal) }
    catch (error) {
      signal.throwIfAborted()
      if (attempt >= 6 || !(error instanceof Retryable || error instanceof TypeError ||
          (error instanceof DOMException && error.name === 'TimeoutError'))) throw error
      const retryAfter = error instanceof Retryable ? error.retryAfter : 0
      if (retryAfter > 65000) throw error
      await pause(Math.max(retryAfter, 1000 * 2 ** attempt) + Math.random() * 500, signal)
    }
  }
}

const banks = [
  'hdfcbank.com','icicibank.com','axisbank.com','sbi.co.in','sbi.bank.in','onlinesbi.com',
  'kotak.com','indusind.com','indusind.bank.in','yesbank.in','idfcfirstbank.com','federalbank.co.in',
  'bankofbaroda.in','canarabank.com','pnb.co.in','unionbankofindia.bank.in','aubank.in',
  'hdfcbank.bank.in','icici.bank.in','axis.bank.in','kotak.bank.in','idfcfirst.bank.in',
]
type Part = {
  headers?: { name: string; value: string }[]
  mimeType?: string; filename?: string; body?: { data?: string; attachmentId?: string; size?: number }
  parts?: Part[]
}
type Message = { id: string; internalDate: string; payload: Part; labelIds?: string[] }
export type Suggestion = Omit<Transfer, 'context' | 'reference'> & {
  key: string; legacyKey?: string; id: string; bank: string; candidates: Person[]; uncertain: boolean
  receivedAt: number; attachment?: Part; ai: string
}
const header = (p: Part, name: string) => p.headers?.find(h => h.name.toLowerCase() === name)?.value || ''
const bytes = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
function flatten(part: Part): Part[] {
  if (part.mimeType?.startsWith('multipart/')) return (part.parts || []).flatMap(flatten)
  return [part]
}

export function extract(message: Message) {
  const { payload } = message
  if (!payload || message.labelIds?.some(x => ['TRASH','SPAM','SENT','DRAFT'].includes(x))) return
  const from = header(payload, 'from').toLowerCase().match(/@([a-z0-9.-]+)>?\s*$/)?.[1]
  const tuition = from === 'indusappstore.com' && /(?:^|<)noreply@indusappstore\.com>?\s*$/i.test(header(payload, 'from'))
  const bank = tuition ? from : banks.find(domain => from === domain || from?.endsWith('.' + domain))
  const results = header(payload, 'authentication-results').toLowerCase()
  if (!bank || !/^\s*mx\.google\.com;/.test(results) || !results.split(';').some(result =>
    /\bdmarc=pass\b/.test(result) && result.match(/header\.from=([\w.-]+)/)?.[1] === from)) return
  let subject = header(payload, 'subject').trim()
  // Some Indus receipts carry the rupee sign in an RFC 2047 encoded word.
  const encoded = tuition && subject.match(/^=\?utf-8\?b\?([a-z0-9+/=]+)\?=$/i)
  if (encoded) {
    try { subject = new TextDecoder('utf-8', { fatal: true }).decode(bytes(encoded[1])) }
    catch { return }
  }
  if (/^(?:re|fw|fwd):|otp|verification code|statement|offer|pending|failed|declined|refund|reversal|unsuccessful|request for|mandate|credit card/i.test(subject)) return
  const parts = flatten(payload)
  const bodies = ['text/plain','text/html'].map(type => parts.find(part => part.mimeType === type && !part.filename && part.body?.data))
  const date = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Kolkata'}).format(Number(message.internalDate))
  let text = ''
  for (const body of bodies) {
    if (!body?.body?.data || body.body.data.length > 800000) continue
    text = new TextDecoder().decode(bytes(body.body.data))
    // Never render a mail DOM or load remote tracking images.
    if (body.mimeType === 'text/html') text = decodeHTML(text.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '))
    if (tuition) {
      const transfer = parseTuition(text, subject, date)
      if (transfer) return { bank, transfer, attachment: undefined }
      continue
    }
    if (!/view (?:this )?(?:message|email) in|html[- ]only|requires html/i.test(text)) break
  }
  if (tuition) return
  const transfer = parseTransfer(text, date)
  if (!transfer) return
  const images = parts.filter(part => /^image\/(png|jpeg|webp)$/.test(part.mimeType || '') &&
    /receipt|screenshot|transaction|payment|proof/i.test(part.filename || '') &&
    !/logo|banner|icon/i.test(part.filename || '') && (part.body?.size ?? 0) <= 6000000 &&
    (part.body?.data || part.body?.attachmentId))
  return { bank, transfer, attachment: images.length === 1 ? images[0] : undefined }
}

export async function digest(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(hash)].map(n => n.toString(16).padStart(2, '0')).join('')
}

type Listing = { messages?: { id: string }[]; nextPageToken?: string }
export async function scan(connection: Connection, uid: string, contacts: Person[], signal: AbortSignal,
  cache: Map<string, Suggestion | null>, onProgress?: (done: number, total: number) => void) {
  const q = 'newer_than:30d -in:sent -in:drafts {' + banks.map(b => 'from:' + b).join(' ') +
    ' from:noreply@indusappstore.com} {credited debited received sent paid transferred deposited subject:"Home Tuition Fee"} -subject:OTP -subject:statement'
  const ids: string[] = []
  let page = ''
  do {
    const url = new URLSearchParams({q, maxResults: '100', ...(page ? {pageToken:page} : {})})
    const list = await get<Listing>(connection.token, 'messages?' + url, signal)
    ids.push(...(list.messages ?? []).map(message => message.id))
    page = list.nextPageToken || ''
  } while (page && ids.length < 300)
  const listed = new Set(ids)
  for (const id of cache.keys()) if (!listed.has(id)) cache.delete(id)
  const queue = ids.filter(id => !cache.has(id))
  let failed = 0
  let done = ids.length - queue.length
  onProgress?.(done, ids.length)
  // Gmail permits 6,000 units per user per minute. A full message costs
  // 60 units. Share one start schedule across workers with room for listing.
  let nextRead = 0
  async function worker() {
    while (queue.length) {
      signal.throwIfAborted()
      const id = queue.shift()!
      const now = Date.now()
      const wait = Math.max(0, nextRead - now)
      nextRead = now + wait + 675
      if (wait) await pause(wait, signal)
      try {
        const message = await get<Message>(connection.token, 'messages/' + encodeURIComponent(id) + '?format=full', signal)
        const alert = extract(message)
        const matches = alert && matchContacts(alert.transfer, contacts)
        if (!alert || !matches) { cache.set(id, null); continue }
        const {context, reference, ...fields} = alert.transfer
        const ai = fields.tuition ? 'unclear' : await classifyLocally(context, signal)
        if (ai === 'routine') { cache.set(id, null); continue }
        const identity = reference ? 'ref:' + reference : 'message:' + id
        // Two mailboxes can receive the same alert. Preserve earlier decisions
        // while keeping unrelated Gmail message IDs private to their mailbox.
        const legacyKey = await digest([uid, connection.email.toLowerCase(), identity].join('|'))
        const messageId = header(message.payload, 'message-id').trim()
        const shared = reference ? identity : /^<[^<>\s]+@[^<>\s]+>$/.test(messageId) ? 'mid:' + messageId : ''
        const key = shared ? await digest([uid, alert.bank, fields.direction, fields.amount, shared].join('|')) : legacyKey
        cache.set(id, { ...fields, ...matches, uncertain: matches.uncertain || ai === 'unclear',
          receivedAt: Number(message.internalDate), ai, key, legacyKey, bank: alert.bank, id, attachment: alert.attachment })
      } catch (error) {
        if (signal.aborted || error instanceof Expired) throw error
        failed++
      } finally {
        if (!signal.aborted) onProgress?.(++done, ids.length)
      }
    }
  }
  await Promise.all([worker(), worker(), worker()])
  const suggestions = new Map<string, Suggestion>()
  for (const id of ids) {
    const s = cache.get(id)
    if (s && !suggestions.has(s.key)) suggestions.set(s.key, s)
  }
  return { checkedAt: Date.now(), items: [...suggestions.values()], truncated: Boolean(page), failed, count: ids.length - failed }
}

export async function attachmentContent(connection: Connection, item: Suggestion, signal: AbortSignal) {
  const part = item.attachment
  if (!part?.body || !part.mimeType) throw new Error('Image unavailable')
  const content = part.body.data || (await get<{data:string}>(connection.token,
    'messages/' + encodeURIComponent(item.id) + '/attachments/' + encodeURIComponent(part.body.attachmentId!), signal)).data
  return content
}

export async function originalImage(connection: Connection, item: Suggestion, signal: AbortSignal, content?: string) {
  const data = bytes(content ?? await attachmentContent(connection, item, signal))
  if (!data.length || data.length > 6000000) throw new Error('Image unavailable')
  const bitmap = await createImageBitmap(new Blob([data], {type: item.attachment?.mimeType}))
  try {
    if (bitmap.width * bitmap.height > 24000000) throw new Error('Image too large')
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.9)
  } finally { bitmap.close() }
}

const ist = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric',
  hour: 'numeric', minute: '2-digit', hour12: true,
})
export function mailTime(timestamp: number) {
  return ist.format(timestamp).replace(/(am|pm)$/i, t => t.toUpperCase()) + ' IST'
}

export function alertImage(item: Suggestion) {
  const canvas = document.createElement('canvas')
  canvas.width = 960
  canvas.height = 340
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, 960, 340)
  ctx.fillStyle = '#344866'
  ctx.font = '32px sans-serif'
  ctx.fillText('Gmail alert excerpt • ' + item.bank, 40, 64, 875)
  ctx.font = 'bold 48px sans-serif'
  ctx.fillStyle = '#172337'
  ctx.fillText('“… ' + item.excerpt + ' …”', 40, 161, 875)
  ctx.font = '28px sans-serif'
  ctx.fillText('Email received ' + mailTime(item.receivedAt), 40, 240)
  ctx.fillText('Redacted by TallyBack. Verify against your bank records.', 40, 297, 875)
  return canvas.toDataURL('image/png')
}
