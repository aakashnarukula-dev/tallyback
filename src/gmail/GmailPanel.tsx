import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, LoaderCircle, Mail, RefreshCw } from 'lucide-react'
import { normalizePhone, type Person } from '../data'
import { money } from '../currency'
import { authorize, type AccountSettings, type Connection, Expired, gmailClientId, loadIdentity, revoke, scan, type Suggestion } from './client'
import { restore, watchDecisions } from './decisions'
import { SuggestionRow, type Ledger } from './Review'

type Props = Ledger & { contacts: Person[] }
type Results = Awaited<ReturnType<typeof scan>>
const manage = 'https://myaccount.google.com/connections'

type End = (message: string, expired?: Connection) => void
type ScanState = { results?: Results; busy: boolean; error: string; progress: string }
type Report = (account: Connection, state?: ScanState) => void

// Keep each account's cache, requests and expiry independent across profile edits.
function Mailbox({ connection, uid, directory, end, refresh, report }: {
  connection: Connection; uid: string; directory: string; end: End; refresh: number; report: Report
}) {
  const [results, setResults] = useState<Results>()
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const cache = useRef({ directory, items: new Map<string, Suggestion | null>() })

  useEffect(() => {
    report(connection, { results, busy, error, progress })
  }, [connection, report, results, busy, error, progress])
  useEffect(() => () => report(connection), [connection, report])
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const expire = () => end('A Gmail connection expired. Reconnect from your profile.', connection)
    const timeout = window.setTimeout(expire, Math.max(0, connection.expires - Date.now()))
    if (cache.current.directory !== directory) {
      setResults(undefined)
      cache.current = { directory, items: new Map() }
    }
    let running = false
    let last = 0
    async function update() {
      if (document.hidden || running || Date.now() - last < 60000) return
      running = true
      last = Date.now()
      setBusy(true)
      setProgress('')
      setError('')
      try {
        const result = await scan(connection, uid, JSON.parse(directory), signal, cache.current.items,
          (done, total) => {
            if (!signal.aborted && (done % 5 === 0 || done === total)) setProgress(done + ' of ' + total)
          })
        if (!signal.aborted) setResults(result)
      } catch (err) {
        if (signal.aborted) return
        if (err instanceof Expired) expire()
        else setError('Refresh failed. Check Gmail access and try again.')
      } finally {
        running = false
        if (!signal.aborted) setBusy(false)
      }
    }
    void update()
    const timer = window.setInterval(update, 300000)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      clearTimeout(timeout)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [connection, directory, uid, end, refresh])

  return null
}

export default function GmailPanel({ connections, end, ...ledger }: Props & {
  connections: Connection[]; end: End
}) {
  const [open, setOpen] = useState(true)
  const [error, setError] = useState('')
  const [scans, setScans] = useState(() => new Map<Connection, ScanState>())
  const report = useCallback<Report>((account, state) => {
    setScans(current => {
      const next = new Map(current)
      if (state) next.set(account, state)
      else next.delete(account)
      return next
    })
  }, [])
  const [decisions, setDecisions] = useState<Map<string,string>>()
  const [refresh, setRefresh] = useState(0)
  const { uid, owner, entries, contacts } = ledger
  const people = new Map<string, Person>()
  for (const person of [...entries.flatMap(e => [e.lender, e.borrower]), ...contacts]) {
    const phone = normalizePhone(person.phone)
    if (phone && phone !== normalizePhone(owner.phone)) people.set(phone, {name: person.name, phone: person.phone})
  }
  const directory = JSON.stringify([...people.values()].sort((a, b) => a.phone.localeCompare(b.phone)))
  useEffect(() => watchDecisions(uid, setDecisions, () => end('Could not verify your import history. Reconnect after checking your account.')), [uid, end])

  const states = connections.map(account => scans.get(account))
  const busy = states.some(state => !state || state.busy)
  const complete = states.every(state => state?.results && !state.error)
  const merged = new Map<string, {item: Suggestion; connection: Connection; keys: Set<string>}>()
  for (const connection of connections) {
    for (const item of scans.get(connection)?.results?.items ?? []) {
      const row = merged.get(item.key) ?? { item, connection, keys: new Set([item.key]) }
      if (item.legacyKey) row.keys.add(item.legacyKey)
      merged.set(item.key, row)
    }
  }
  const rows = decisions ? [...merged.values()].sort((a,b) => b.item.date.localeCompare(a.item.date)) : []
  const items = rows.filter(row => ![...row.keys].some(key => decisions?.has(key)))
  const skipped = rows.filter(row => ![...row.keys].some(key => decisions?.get(key) === 'added') &&
    [...row.keys].some(key => decisions?.get(key) === 'skipped'))
  async function restoreSkipped(keys: Set<string>) {
    setError('')
    try {
      await Promise.all([...keys].filter(key => decisions?.get(key) === 'skipped').map(key => restore(uid,key)))
    } catch { setError('Could not restore this payment.') }
  }
  const clearMatches = items.map(row => row.item).filter(item => !item.uncertain)
  const total = (direction: Suggestion['direction']) => money.format(clearMatches.reduce((sum, item) =>
    item.direction === direction ? sum + item.amount : sum, 0))
  return <section className="mail-panel" aria-label="Gmail suggestions">
    {connections.map(connection => <Mailbox key={connection.email} {...{connection, uid, directory, end, refresh, report}} />)}
    <div className="mail-heading">
      <button className="mail-line mail-toggle" type="button" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Mail size={21} /><span>Gmail suggestions</span>
        {!open && items.length > 0 && <small>{items.length} to review</small>}
        <ChevronDown className={open ? 'expanded' : ''} size={18} />
      </button>
      <button type="button" className="icon-button" aria-label="Refresh Gmail" title="Refresh Gmail" disabled={busy} onClick={() => setRefresh(n => n + 1)}>
        {busy ? <LoaderCircle className="spin" size={18} /> : <RefreshCw size={18} />}
      </button>
    </div>
    <div hidden={!open}>
      <div className="mail-body">
        {error && <p role="alert">{error}</p>}
        <div role="status">
          {connections.map((account, i) => {
            const state = states[i]
            const result = state?.results
            return <small key={account.email}>
              {connections.length > 1 && 'Inbox ' + (i + 1) + ' · '}
              {state?.error || (!result || state.busy ? 'Checking recent alerts… ' + (state?.progress || '') :
                result.count + ' emails checked' + (result.truncated ? ' (latest 300 only)' : '') +
                (result.failed ? '. Could not read ' + result.failed + '. Refresh to retry.' : '.'))}
            </small>
          })}
          {decisions && (items.length ? <strong>{items.length} to review{clearMatches.length > 0 && <> • {total('credit')} received • {total('debit')} sent</>}
            {clearMatches.length !== items.length && <small>Uncertain matches are excluded from totals.</small>}</strong> :
            !busy && (complete && !states.some(state => state?.results?.failed || state?.results?.truncated) ?
              'No new personal transfers matched your contacts.' : 'Scan incomplete. Some payments may be missing.'))}
          <small>These suggestions are private and excluded from balances.</small>
        </div>
        {items.map(({item, connection}) => <SuggestionRow key={connection.email + ':' + item.key} {...ledger} item={item}
          inbox={connections.length > 1 ? connections.indexOf(connection) + 1 : undefined} connection={connection} />)}
        {skipped.length > 0 && <details>
          <summary>Skipped payments ({skipped.length})</summary>
          {skipped.map(({item, keys}) => <div className="mail-line" key={item.key}>
            <span>{item.candidates[0].name} • {money.format(item.amount)}<small>{item.date}</small></span>
            <button type="button" className="secondary-button" onClick={() => restoreSkipped(keys)}>Restore</button>
          </div>)}
        </details>}
      </div>
    </div>
  </section>
}

export function GmailSettings({ connections, onChange }: AccountSettings) {
  const [ready, setReady] = useState(false)
  const [action, setAction] = useState<'connect' | 'disconnect' | null>(null)
  const [notice, setNotice] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (!gmailClientId) return
    let active = true
    loadIdentity().then(() => {
      if (active) setReady(true)
    }).catch(() => {
      if (active) setNotice('Could not load Google. Close and reopen these settings to retry.')
    })
    return () => { active = false }
  }, [])

  async function connect() {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setAction('connect')
    setNotice('')
    try {
      const next = await authorize(controller.signal)
      if (controller.signal.aborted) return
      const same = (account: Connection) => account.email.toLowerCase() === next.email.toLowerCase()
      if (connections.some(same)) setNotice('That account is already connected. Choose a different Google account.')
      else onChange(current => current.length < 2 && !current.some(same) ? [...current, next] : current)
    } catch (err) {
      if (!controller.signal.aborted) setNotice(err instanceof Error ? err.message : 'Could not connect to Gmail.')
    } finally {
      if (!controller.signal.aborted) setAction(null)
    }
  }

  async function disconnect(connection: Connection) {
    if (action) return
    setAction('disconnect')
    onChange(current => current.filter(account => account !== connection))
    const removed = await revoke(connection).catch(() => false)
    setNotice(removed ? 'Gmail disconnected.' : 'Disconnected from this tab. Remove remaining access in your Google Account.')
    setAction(null)
  }

  return <div className="mail-settings">
    {notice && <p role="status">{notice}</p>}
    {connections.map((account, index) => (
      <div className="mail-account" key={account.email}>
        <Mail size={20} aria-hidden="true" />
        <div><strong>{account.email}</strong><small>Inbox {index + 1} · Read-only access</small></div>
        <button type="button" className="secondary-button" disabled={Boolean(action)}
          aria-label={'Disconnect Gmail ' + account.email} onClick={() => disconnect(account)}>Disconnect</button>
      </div>
    ))}
    {connections.length > 0 && <p>Review payment suggestions on Dues. TallyBack checks each inbox every five minutes while this tab is active.</p>}
    {action === 'disconnect' ? <p role="status">Disconnecting…</p> : connections.length < 2 && <>
      <p>Connect up to two accounts. Google grants read access to each mailbox. TallyBack checks the last 30 days of supported alerts and matches them to contacts and dues on this device.</p>
      <p>On-device AI filters routine spending. Review each match before sharing the amount and receipt image. TallyBack cannot send or edit emails.</p>
      {gmailClientId ? <button className="primary-button" type="button" disabled={!ready || Boolean(action)} onClick={connect}>
        {action ? 'Connecting…' : connections.length ? 'Add second Gmail account' : 'Connect Gmail'}
      </button> : <p>Google access is awaiting setup. You can still add payments manually.</p>}
    </>}
    <small>Reloading or signing out clears both connections. Each account expires separately. Your phone sign-in stays separate.</small>
    <small><a href="/privacy" target="_blank" rel="noreferrer">Privacy and supported banks</a> • <a href={manage} target="_blank" rel="noreferrer">Manage Google access</a></small>
  </div>
}
