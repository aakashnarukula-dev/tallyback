import { useEffect, useState } from 'react'
import { ArrowDownLeft, ArrowUpRight, ChevronDown } from 'lucide-react'
import { money } from '../currency'
import { normalizePhone, type Person, type LedgerEntry, type RepaymentRequest } from '../data'
import { entryRemainingAmount } from '../ledger-calculations'
import { eligibleDues } from './analysis'
import { mailTime, alertImage, originalImage, type Connection, type Suggestion } from './client'
import { savedImage } from './sync'
import { dismiss } from './decisions'

export type Import = {
  key: string; contact: Person; entry?: LedgerEntry; image: File; date: string
  method: Suggestion['method']; amount: number; direction: Suggestion['direction']; occasion: string
}
export type Ledger = {
  uid: string; owner: Person; entries: LedgerEntry[]; payments: RepaymentRequest[]
  onSave: (data: Import) => Promise<void>
}
type Props = Ledger & { item: Suggestion; connection: Connection; inbox?: number }

function Review({ item, owner, entries, payments, uid, onSave, connection }: Props) {
  const [phone, setPhone] = useState(item.uncertain ? '' : item.candidates[0].phone)
  const [target, setTarget] = useState('')
  const [date, setDate] = useState(item.date)
  const [occasion, setOccasion] = useState('')
  const [original, setOriginal] = useState('')
  const [excerpt] = useState(() => alertImage(item))
  const [useOriginal, setUseOriginal] = useState(Boolean(item.attachment))
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [acknowledged, setAcknowledged] = useState(false)
  const contact = item.candidates.find(p => p.phone === phone)
  const dues = contact ? eligibleDues(item, contact, owner, entries) : []
  const entry = dues.find(d => d.id === target)
  const received = item.direction === 'credit'
  const adding = !received && target === 'new'
  const image = useOriginal ? original : excerpt
  const duplicate = contact && (payments.some(p => p.status !== 'rejected' && p.amount === item.amount &&
    p.paidAt === date && normalizePhone(received ? p.borrowerPhone : p.lenderPhone) === normalizePhone(phone)) ||
    (!received && entries.some(e => normalizePhone(e.borrower.phone) === normalizePhone(phone) &&
      e.date === date && e.amount === item.amount)))

  useEffect(() => {
    if (!useOriginal || original) return
    const controller = new AbortController()
    const source = connection.savedId ? savedImage(connection,item.id,controller.signal) : Promise.resolve(undefined)
    source.then(content => originalImage(connection, item, controller.signal, content)).then(data => {
      if (!controller.signal.aborted) setOriginal(data)
    }).catch(() => {
      if (!controller.signal.aborted) {
        setUseOriginal(false)
        setError('Could not load the original. Review the redacted excerpt instead.')
      }
    })
    return () => controller.abort()
  }, [connection, item, original, useOriginal])

  async function apply(skip: boolean) {
    if (working) return
    setWorking(true)
    setError('')
    try {
      if (skip) return await dismiss(uid, item.key)
      if (!contact || (!entry && !adding) || !acknowledged || !image || !date) throw new Error()
      const blob = await (await fetch(image)).blob()
      const file = new File([blob], useOriginal ? 'payment-image.jpg' : 'redacted-email-excerpt.png', { type: blob.type })
      await onSave({ key: item.key, entry, contact, date, amount: item.amount, method: item.method,
        direction: item.direction, occasion: occasion.trim(), image: file })
    } catch {
      setError('Could not save. Check your connection and whether this payment or due has already changed.')
    } finally { setWorking(false) }
  }

  return <fieldset className="mail-review" disabled={working} onChange={e => {
    if (!(e.target instanceof HTMLInputElement && e.target.name === 'share')) setAcknowledged(false)
  }}>
    <p>{item.uncertain ? 'Is this a personal transfer? Check the name and number.' :
      received ? 'Was this a repayment to you?' : 'What was this payment for?'}</p>
    {item.tuition && <p>Home tuition transfer to a number ending in {item.tuition.suffix}. Confirm the full number before continuing. The {money.format(item.tuition.fee)} convenience fee is excluded.</p>}
    {item.bankLabel && <p>Bank label “{item.bankLabel}” may be shortened. Verify the person in Gmail before choosing a number.</p>}
    <small>{item.bank} · {item.method} · Email received {mailTime(item.receivedAt)}</small>
    <a href={'https://mail.google.com/mail/?authuser=' + encodeURIComponent(connection.email) + '#all/' + encodeURIComponent(item.id)}
      target="_blank" rel="noreferrer">Check original in Gmail</a>
    <label>Who was it {received ? 'from' : 'for'}?
      <select value={phone} onChange={e => { setPhone(e.target.value); setTarget('') }}>
        <option value="">Choose a contact</option>
        {item.candidates.map(p => <option key={p.phone} value={p.phone}>{p.phone} • {p.name}</option>)}
      </select>
    </label>
    {contact && <small>{contact.name} • {contact.phone}</small>}
    {contact && (dues.length || !received ? <label>How should TallyBack record it?
      <select value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">Choose an action</option>
        {dues.map(d => <option key={d.id} value={d.id}>{money.format(entryRemainingAmount(d))} • {d.occasion} ({d.date})</option>)}
        {!received && <option value="new">I lent this money • Create a due</option>}
      </select>
    </label> : <p>No eligible due for this credit. Check for a pending payment, a smaller balance or an already settled due. You can leave this here for later.</p>)}
    {entry && <small>{entry.occasion} • {entry.date} • {money.format(entryRemainingAmount(entry))} due</small>}
    {adding && <label>What was the loan for?
      <input value={occasion} maxLength={80} onChange={e => setOccasion(e.target.value)} placeholder="e.g. Train tickets" />
    </label>}
    {(entry || adding) && contact && <>
      <label>Payment date (defaults to email date)
        <input type="date" value={date} max={new Intl.DateTimeFormat('sv-SE').format(new Date())} onChange={e => setDate(e.target.value)} />
      </label>
      {duplicate && <p className="mail-warning">A payment or due for this amount and date already exists. Check for a duplicate before continuing.</p>}
      {entry && <p>{received ? 'Balance after recording' : 'Balance after lender approval'} • {money.format(entryRemainingAmount(entry) - item.amount)}</p>}
      <strong>Image to share</strong>
      {!useOriginal && <small>Redacted text from the email, rendered as an image. This is not an original bank screenshot.</small>}
      {item.attachment && <label className="mail-check"><input type="checkbox" checked={useOriginal} onChange={e => setUseOriginal(e.target.checked)} />Use the original email attachment. Check it for private details.</label>}
      {image ? <img className="mail-image" src={image} alt={useOriginal ? 'Original payment attachment' : 'Redacted alert excerpt: ' + item.excerpt} /> : <p>Loading image…</p>}
      <label className="mail-check"><input name="share" type="checkbox" disabled={!image} checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />
        I checked the transfer. Share {money.format(item.amount)} and this image with {contact.name} ({contact.phone}).
      </label>
      <button type="button" className="primary-button" disabled={!acknowledged || !date || !image || (adding && !occasion.trim())} onClick={() => void apply(false)}>
        {adding ? 'Create shared due' : received ? 'Record payment' : 'Submit for approval'}
      </button>
    </>}
    <button type="button" className="secondary-button" onClick={() => void apply(true)}>Skip this transaction</button>
    {error && <p role="alert">{error}</p>}
  </fieldset>
}

export function SuggestionRow(props: Props) {
  const [open, setOpen] = useState(false)
  const { item } = props
  const incoming = item.direction === 'credit'
  const label = item.candidates.length > 1 ? 'Check contact' :
    (item.uncertain ? 'Possibly ' : '') + item.candidates[0].name
  const who = item.tuition ? label + ' · ' + item.tuition.suffix : label
  const Icon = incoming ? ArrowDownLeft : ArrowUpRight
  return <article className="mail-row">
    <button className="mail-line" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Icon size={20} /><span>{who}
        <small><time dateTime={new Date(item.receivedAt).toISOString()} title="Email received">{mailTime(item.receivedAt)}</time>
          {props.inbox && ' · Inbox ' + props.inbox}</small>
        {item.uncertain && <small>Needs your input</small>}</span>
      <strong>{money.format(item.amount)}<small>{incoming ? 'Received' : 'Sent'}</small></strong>
      <ChevronDown size={18} className={open ? 'expanded' : ''} />
    </button>
    {open && <Review {...props} />}
  </article>
}
