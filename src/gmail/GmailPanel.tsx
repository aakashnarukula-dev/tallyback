import { useEffect, useRef, useState } from 'react'
import { ChevronDown, LoaderCircle, Mail, RefreshCw } from 'lucide-react'
import { normalizePhone, type Person } from '../data'
import { money } from '../currency'
import { authorize, type Connection, Expired, gmailClientId, loadIdentity, revoke, scan, type Suggestion } from './client'
import { restore, watchDecisions } from './decisions'
import { SuggestionRow, type Ledger } from './Review'

type Props = Ledger & { contacts: Person[] }
type Results = Awaited<ReturnType<typeof scan>>
const manage = 'https://myaccount.google.com/connections'

function Inbox({ ledger, connection, end }: {
  ledger: Props; connection: Connection; end: (message: string) => void
}) {
  const [results, setResults] = useState<Results>()
  const [progress, setProgress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [decisions, setDecisions] = useState<Map<string,string>>()
  const [refresh, setRefresh] = useState(0)
  const { uid, owner, entries, contacts } = ledger
  const people = new Map<string, Person>()
  for (const person of [...entries.flatMap(e => [e.lender, e.borrower]), ...contacts]) {
    const phone = normalizePhone(person.phone)
    if (phone && phone !== normalizePhone(owner.phone)) people.set(phone, {name: person.name, phone: person.phone})
  }
  const directory = JSON.stringify([...people.values()].sort((a, b) => a.phone.localeCompare(b.phone)))
  const cache = useRef({ directory, items: new Map<string, Suggestion | null>() })

  useEffect(() => watchDecisions(uid, setDecisions, () => end('Could not verify your import history. Reconnect after checking your account.')), [uid, end])
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    const expire = () => end('Gmail access expired. Connect again to refresh.')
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

  const items = results?.items.filter(item => decisions && !decisions.has(item.key)) || []
  const skipped = results?.items.filter(item => decisions?.get(item.key) === 'skipped') || []
  const clearMatches = items.filter(item => !item.uncertain)
  const total = (direction: Suggestion['direction']) => money.format(clearMatches.reduce((sum, item) =>
    item.direction === direction ? sum + item.amount : sum, 0))
  return <>
    <div className="mail-line">
      <span>{connection.email}<small>Checks every five minutes while this tab is active.</small></span>
      <button type="button" className="icon-button" aria-label="Refresh Gmail" title="Refresh Gmail" disabled={busy} onClick={() => setRefresh(n => n + 1)}>
        {busy ? <LoaderCircle className="spin" size={18} /> : <RefreshCw size={18} />}
      </button>
      <button className="secondary-button" type="button" onClick={async () => {
        end('Disconnected from this tab.')
        if (!await revoke(connection)) end('Disconnected from this tab. Remove remaining access in your Google Account.')
      }}>Disconnect</button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div role="status">
      {busy ? 'Checking recent bank alerts… ' + progress : !error && results && decisions && <>
        {items.length ? <strong>{items.length} to review{clearMatches.length > 0 && <> • {total('credit')} received • {total('debit')} sent</>}
          {clearMatches.length !== items.length && <small>Uncertain matches are excluded from totals.</small>}</strong> :
          results.failed || results.truncated ? 'Scan incomplete. Some payments may be missing.' :
          'No new personal transfers matched your contacts.'}
        <small>{results.count} emails checked{results.truncated ? ' (latest 300 only)' : ''}.
          {results.failed ? ' Could not read ' + results.failed + '. Refresh to retry.' : ''}
          {' '}These suggestions are private and excluded from balances.</small>
      </>}
    </div>
    {items.map(item => <SuggestionRow key={item.key} {...ledger} item={item} connection={connection} />)}
    {skipped.length > 0 && <details>
      <summary>Skipped payments ({skipped.length})</summary>
      {skipped.map(item => <div className="mail-line" key={item.key}>
        <span>{item.candidates[0].name} • {money.format(item.amount)}<small>{item.date}</small></span>
        <button type="button" className="secondary-button" onClick={() => restore(uid,item.key).catch(() => setError('Could not restore this payment.'))}>Restore</button>
      </div>)}
    </details>}
  </>
}

export default function GmailPanel(props: Props) {
  const [open, setOpen] = useState(false)
  const [ready, setReady] = useState(false)
  const [connection, setConnection] = useState<Connection>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  const [end] = useState(() => (message: string) => {
    setConnection(undefined)
    setNotice(message)
  })
  function toggle() {
    setOpen(!open)
    if (!open && !ready && gmailClientId) {
      setNotice('')
      loadIdentity().then(() => setReady(true)).catch(() => setNotice('Could not load Google. Close and reopen this panel to retry.'))
    }
  }

  async function connect() {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setNotice('')
    try {
      const next = await authorize(controller.signal)
      if (!controller.signal.aborted) setConnection(next)
    } catch (err) {
      if (!controller.signal.aborted) setNotice(err instanceof Error ? err.message : 'Could not connect to Gmail.')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <section className="mail-panel" aria-label="Gmail suggestions">
    <button className="mail-line mail-toggle" type="button" onClick={toggle} aria-expanded={open}>
      <Mail size={21} /><span>Gmail suggestions</span>
      <small>{connection ? 'Connected' : 'Optional'}</small>
      <ChevronDown className={open ? 'expanded' : ''} size={18} />
    </button>
    <div hidden={!open}>
      <div className="mail-body">
        {notice && <p role="status">{notice}</p>}
        {connection ? <Inbox ledger={props} connection={connection} end={end} /> : <>
          <h2>Find payments between people</h2>
          <p>Connect your own Gmail to check the last 30 days of Indian bank alerts. Google grants read access to your mailbox. TallyBack searches supported banks and matches names to your contacts and existing dues on this device.</p>
          <p>On-device AI filters routine spending. Check each match before sharing the amount and a receipt image with the other person. No emails are sent or changed.</p>
          <small>Access lasts until you reload, sign out or the Google token expires. Your phone sign-in stays separate.</small>
          {gmailClientId ? <button className="primary-button" type="button" disabled={!ready || busy} onClick={connect}>
            {busy ? 'Connecting…' : 'Connect Gmail'}
          </button> : <p>Google access is awaiting setup. You can still add payments manually.</p>}
        </>}
        <small><a href="/privacy" target="_blank" rel="noreferrer">Privacy and supported banks</a> • <a href={manage} target="_blank" rel="noreferrer">Manage Google access</a></small>
      </div>
    </div>
  </section>
}
