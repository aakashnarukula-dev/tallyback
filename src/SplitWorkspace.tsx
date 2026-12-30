import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { splitEditorPath, splitIdFromEditorPath } from './routes'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Plus,
  Save,
  Split,
  Trash2,
} from 'lucide-react'
import { normalizePhone, Person } from './data'
import { money } from './currency'
import {
  markSplitRecipientPaid,
  newRecipient,
  saveSplitPage,
  SplitContact,
  SplitDraft,
  SplitPage,
  subscribeOwnedSplits,
  subscribeSplitContacts,
} from './firebase-splits'
import { auth } from './firebase'
import { SkeletonList } from './Skeleton'

// A split is the whole group's cost, so a new one starts with the owner's own
// share, already paid, and the people they are collecting from below it.
const blankDraft = (owner?: Person): SplitDraft => ({
  title: '',
  description: '',
  active: false,
  recipients: owner
    ? [{ ...newRecipient(), name: owner.name, phone: normalizePhone(owner.phone), status: 'paid' }, newRecipient()]
    : [newRecipient()],
})

function draftFromPage(page: SplitPage, contacts: Record<string, SplitContact>): SplitDraft {
  return {
    id: page.id,
    revision: page.updatedAt,
    title: page.title,
    description: page.description || '',
    active: page.active,
    recipients: page.recipients.map((row) => ({
      ...row,
      phone: contacts[row.id]?.phone || '',
    })),
  }
}

export default function SplitWorkspace({ currentUser, onNotice }: { currentUser: Person; onNotice: (message: string) => void }) {
  const [pages, setPages] = useState<SplitPage[]>([])
  const [selectedId, setSelectedId] = useState(() => splitIdFromEditorPath(window.location.pathname))
  const [contacts, setContacts] = useState<{ splitId: string; rows: Record<string, SplitContact> } | null>(null)
  const [editedDraft, setEditedDraft] = useState<SplitDraft | null>(null)
  const [contactsError, setContactsError] = useState('')
  const [loadError, setLoadError] = useState(false)
  const [editorError, setEditorError] = useState('')
  const [recordingId, setRecordingId] = useState('')
  const selectedPage = pages.find((page) => page.id === selectedId)
  const ownsSelection = Boolean(selectedPage)
  const contactsReady = !selectedId || contacts?.splitId === selectedId
  const latestDraft = useMemo(() => selectedPage && contacts?.splitId === selectedId
    ? draftFromPage(selectedPage, contacts.rows)
    : blankDraft(), [contacts, selectedId, selectedPage])
  const draft = editedDraft ?? latestDraft
  const changedOnAnotherDevice = Boolean(editedDraft?.id && editedDraft.revision && selectedPage?.updatedAt
    && editedDraft.revision !== selectedPage.updatedAt
    && String(editedDraft.revision) !== String(selectedPage.updatedAt))

  function setDraft(update: (current: SplitDraft) => SplitDraft) {
    setEditedDraft((current) => update(current ?? latestDraft))
    setEditorError('')
  }
  const [creating, setCreating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!auth?.currentUser) return
    return subscribeOwnedSplits(auth.currentUser.uid, (nextPages) => {
      setPages(nextPages)
      setLoading(false)
    }, () => {
      setLoading(false)
      setLoadError(true)
    })
  }, [onNotice])

  // A split opened straight from its URL (new tab, typed link) has no list entry behind it,
  // so slot /splits in underneath; back, swipe and the editor's arrow then all land on the list.
  useEffect(() => {
    const path = window.location.pathname
    if (!splitIdFromEditorPath(path) || window.history.state?.tallyBackSplitEditor) return
    window.history.replaceState(null, '', splitEditorPath(''))
    window.history.pushState({ tallyBackSplitEditor: true }, '', path)
  }, [])

  // Back/forward between /splits and /splits/<slug> opens or closes the editor.
  useEffect(() => {
    const syncEditorWithUrl = () => {
      if (!window.location.pathname.toLowerCase().startsWith('/splits')) return
      const splitId = splitIdFromEditorPath(window.location.pathname)
      setCreating(false)
      setSelectedId(splitId)
      setContacts(null)
      setEditedDraft(null)
      setEditorError('')
    }
    window.addEventListener('popstate', syncEditorWithUrl)
    return () => window.removeEventListener('popstate', syncEditorWithUrl)
  }, [])

  // A /splits/<slug> link to a split this account doesn't own falls back to the list.
  useEffect(() => {
    if (loading || !selectedId || pages.some((page) => page.id === selectedId)) return
    if (splitIdFromEditorPath(window.location.pathname) !== selectedId) return
    if (window.history.state?.tallyBackSplitEditor) window.history.back()
    else window.history.replaceState(null, '', splitEditorPath(''))
    setSelectedId('')
    // Only checked once the list first loads; later saves add their page a moment after.
  }, [loading])

  useEffect(() => {
    if (!selectedId || !ownsSelection) return
    return subscribeSplitContacts(selectedId, (rows) => {
      setContactsError('')
      setContacts({ splitId: selectedId, rows })
    }, () => setContactsError('Could not load private contact numbers.'))
  }, [selectedId, ownsSelection])

  // Escape, or Backspace outside a text field, closes the editor like the back arrow.
  const editorOpen = creating || Boolean(selectedId)
  useEffect(() => {
    if (!editorOpen) return
    const closeOnKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const typing = target?.closest('input, textarea, select, [contenteditable="true"]')
      if (event.key === 'Escape' || (event.key === 'Backspace' && !typing)) {
        event.preventDefault()
        closeEditorRef.current()
      }
    }
    window.addEventListener('keydown', closeOnKey)
    return () => window.removeEventListener('keydown', closeOnKey)
  }, [editorOpen])

  const ownerPhone = normalizePhone(currentUser.phone)
  const total = useMemo(() => draft.recipients.reduce((sum, row) => sum + (Number(row.amount) || 0), 0), [draft.recipients])
  const paid = useMemo(() => draft.recipients
    .filter((row) => row.status === 'paid' || (row.phone && normalizePhone(row.phone) === ownerPhone))
    .reduce((sum, row) => sum + Number(row.amount || 0), 0), [draft.recipients, ownerPhone])

  function showEditorUrl(splitId: string) {
    const path = splitEditorPath(splitId)
    if (window.location.pathname === path) return
    if (window.history.state?.tallyBackSplitEditor) window.history.replaceState({ tallyBackSplitEditor: true }, '', path)
    else window.history.pushState({ tallyBackSplitEditor: true }, '', path)
  }

  function selectPage(page: SplitPage) {
    showEditorUrl(page.id)
    setCreating(false)
    setSelectedId(page.id)
    setContacts(null)
    setEditedDraft(null)
    setEditorError('')
    setContactsError('')
  }

  function startNew() {
    // Give the new-split editor its own history entry so back closes it like an open split.
    if (!window.history.state?.tallyBackSplitEditor) window.history.pushState({ tallyBackSplitEditor: true }, '', splitEditorPath(''))
    setCreating(true)
    setSelectedId('')
    setContacts(null)
    setEditedDraft(blankDraft(currentUser))
    setEditorError('')
  }

  function closeEditor() {
    // Step back to the list entry the editor was opened from.
    if (window.history.state?.tallyBackSplitEditor) window.history.back()
    else if (splitIdFromEditorPath(window.location.pathname)) window.history.replaceState(null, '', splitEditorPath(''))
    setCreating(false)
    setSelectedId('')
    setContacts(null)
    setEditedDraft(null)
    setEditorError('')
  }

  const closeEditorRef = useRef(closeEditor)
  closeEditorRef.current = closeEditor

  function updateRecipient(id: string, key: 'name' | 'phone' | 'amount', value: string) {
    setDraft((current) => ({
      ...current,
      recipients: current.recipients.map((row) => row.id === id
        ? { ...row, [key]: key === 'amount' ? Number(value) : value }
        : row),
    }))
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!auth?.currentUser || saving || !contactsReady || changedOnAnotherDevice) return
    setEditorError('')
    setSaving(true)
    try {
      const id = await saveSplitPage(draft, auth.currentUser.uid, currentUser)
      showEditorUrl(id)
      setSelectedId(id)
      setCreating(false)
      setEditedDraft(null)
      onNotice('Split saved.')
    } catch (error) {
      setEditorError((error as Error).message || 'Could not save this split.')
    } finally {
      setSaving(false)
    }
  }

  async function copyLink(splitId = selectedId) {
    if (!splitId) {
      onNotice('Save the split before copying its link.')
      return
    }
    const url = `${window.location.origin}/split/${splitId}`
    try {
      await navigator.clipboard.writeText(url)
      onNotice('Public payment link copied.')
    } catch {
      onNotice(url)
    }
  }

  async function markPaid(recipientId: string) {
    if (!selectedId || !auth?.currentUser || editedDraft || recordingId) return
    setRecordingId(recipientId)
    try {
      await markSplitRecipientPaid(selectedId, recipientId, auth.currentUser.uid)
      onNotice('Payment recorded.')
    } catch (error) {
      onNotice((error as Error).message || 'Could not record this payment.')
    } finally {
      setRecordingId('')
    }
  }

  return (
    <section className="split-workspace">
      <div className={`split-admin-layout ${!pages.length ? 'single' : ''} ${editorOpen ? 'editor-open' : ''}`}>
        {pages.length > 0 ? (
          <aside className="split-list-panel">
            <div className="split-list-title"><h2>Your splits</h2><button className="icon-button" type="button" onClick={startNew} aria-label="New split" title="New split"><Plus size={20} /></button></div>
            <div className="split-card-list">
              {pages.map((page) => {
                const paidRows = page.recipients.filter((row) => row.status === 'paid')
                const paidAmount = paidRows.reduce((sum, row) => sum + row.amount, 0)
                const progress = page.totalAmount > 0 ? Math.min(100, Math.round((paidAmount / page.totalAmount) * 100)) : 0
                return (
                  <article key={page.id} className={`split-card ${selectedId === page.id ? 'active' : ''}`}>
                    <button type="button" className="split-card-open" onClick={() => selectPage(page)} aria-label={`Open ${page.title}`}>
                      <span className="split-card-head">
                        <strong>{page.title}</strong>
                        <em className={page.active ? 'live' : ''}>{page.active ? 'Live' : 'Paused'}</em>
                      </span>
                      <span className="split-card-amounts">
                        <span>{money.format(paidAmount)} <small>of {money.format(page.totalAmount)}</small></span>
                        <small>{paidRows.length} of {page.recipients.length} paid</small>
                      </span>
                      <span className="split-card-track" aria-hidden="true"><span style={{ width: `${progress}%` }} /></span>
                    </button>
                    <div className="split-card-actions">
                      <button type="button" onClick={() => copyLink(page.id)}><Copy size={14} /> Copy link</button>
                      <a href={`/split/${page.id}`} target="_blank" rel="noreferrer"><ExternalLink size={14} /> Preview</a>
                    </div>
                  </article>
                )
              })}
            </div>
          </aside>
        ) : null}

        {loading ? (
          <SkeletonList variant="split" count={3} label="Loading splits" />
        ) : loadError ? (
          <div className="people-empty-state" role="alert"><AlertTriangle size={25} /><strong>Could not load your splits</strong><button className="secondary-button" onClick={() => window.location.reload()}>Try again</button></div>
        ) : selectedId && !contactsReady ? (
          <div className="split-loading">
            <button type="button" className="secondary-button" onClick={closeEditor}><ArrowLeft size={18} /> Back to splits</button>
            {contactsError ? <p role="alert">{contactsError}</p> : <SkeletonList variant="split" label="Loading split details" />}
          </div>
        ) : creating || selectedPage ? (
        <form className="split-editor" onSubmit={save} aria-busy={saving}>
          <header className="split-editor-bar">
            <div className="split-editor-title">
              <button className="split-editor-back" type="button" onClick={closeEditor} aria-label="Close split editor"><ArrowLeft size={20} /></button>
              <span><small>{creating ? 'New split' : 'Edit split'}</small><strong>{draft.title || 'Untitled split'}</strong></span>
            </div>
            <div className="split-editor-actions">
              {selectedId ? (
                <>
                  <button className="split-icon-button" type="button" onClick={() => copyLink()} aria-label="Copy link" title="Copy link"><Copy size={16} /><span>Copy link</span></button>
                  <a className="split-icon-button" href={`/split/${selectedId}`} target="_blank" rel="noreferrer" aria-label="Preview" title="Preview"><ExternalLink size={16} /><span>Preview</span></a>
                </>
              ) : null}
              <button className="primary-button split-save-button" type="submit" disabled={saving || changedOnAnotherDevice || Boolean(recordingId)}><Save size={16} /> {saving ? 'Saving…' : 'Save'}</button>
            </div>
          </header>

          {editorError && <p className="form-error" role="alert">{editorError}</p>}
          {changedOnAnotherDevice && (
            <div className="sync-error" role="alert">This split changed while you were editing. <button type="button" className="secondary-button" onClick={() => setEditedDraft(null)}>Load latest version</button></div>
          )}
          <div className="split-form-card split-basics-card">
            <label>Split title<input required value={draft.title} maxLength={100} placeholder="Goa trip" onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} /></label>
            <label className="split-note-field">Short note<textarea value={draft.description} maxLength={280} placeholder="What is everyone contributing towards?" onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} /></label>
            <div className="split-visibility">
              <div><strong>Payment link</strong><p>{draft.active ? 'Anyone with the link can see names, shares, and payment status.' : 'The public payment page is paused. Assigned dues remain visible to their participants.'}</p></div>
              <div className="segmented-toggle" role="group" aria-label="Payment link visibility">
                <button type="button" aria-pressed={!draft.active} onClick={() => setDraft((current) => ({ ...current, active: false }))}>Paused</button>
                <button type="button" aria-pressed={draft.active} onClick={() => setDraft((current) => ({ ...current, active: true }))}>Live</button>
              </div>
            </div>
          </div>

          <div className="split-form-card">
            <div className="split-members-heading">
              <div><h2>People &amp; shares</h2><p>A verified mobile number links a share to that person’s dues.</p></div>
              <div><span>{money.format(paid)} collected</span><strong>{money.format(total)} total</strong></div>
            </div>

            <div className="split-people">
              {draft.recipients.map((row) => {
                const isYou = Boolean(row.phone) && normalizePhone(row.phone) === ownerPhone
                const paidShare = !isYou && row.status === 'paid'
                const savedRow = selectedPage?.recipients.some((item) => item.id === row.id)
                return (
                <div className="split-person" key={row.id}>
                  <input className="split-person-name" aria-label="Member name" required value={row.name} placeholder="Name" maxLength={80} readOnly={paidShare} onChange={(event) => updateRecipient(row.id, 'name', event.target.value)} />
                  <div className="split-member-phone"><span>+91</span><input aria-label="Member mobile number" type="tel" inputMode="tel" value={row.phone.replace(/^\+91/, '')} placeholder="Optional" maxLength={26} readOnly={isYou || (paidShare && Boolean(row.ledgerEntryId))} onChange={(event) => updateRecipient(row.id, 'phone', event.target.value)} /></div>
                  <div className="split-member-amount"><span>₹</span><input aria-label="Share amount" required type="number" min="0.01" max="100000" step="0.01" readOnly={paidShare} value={row.amount || ''} placeholder="0" onChange={(event) => updateRecipient(row.id, 'amount', event.target.value)} /></div>
                  <div className="split-person-actions">
                    {isYou
                      ? <span className="split-paid-pill"><Check size={13} /> Your share</span>
                      : row.status === 'paid'
                      ? <span className="split-paid-pill"><Check size={13} /> Paid</span>
                      : savedRow
                        ? <button className="split-mark-button" type="button" disabled={Boolean(editedDraft || saving || recordingId)} title={editedDraft ? 'Save changes before recording a payment' : 'Record payment'} onClick={() => markPaid(row.id)}><CheckCircle2 size={16} /> <span>{recordingId === row.id ? 'Recording…' : 'Mark paid'}</span></button>
                        : <span className="split-pending-pill">Pending</span>}
                    {row.status !== 'paid' && !isYou && draft.recipients.length > 1 && (
                      <button className="split-remove-button" type="button" aria-label={`Remove ${row.name || 'member'}`} onClick={() => setDraft((current) => ({ ...current, recipients: current.recipients.filter((item) => item.id !== row.id) }))}><Trash2 size={15} /></button>
                    )}
                  </div>
                </div>
                )
              })}
            </div>
            <div className="split-add-row">
              <button className="split-add-member" type="button" disabled={draft.recipients.length >= 50} onClick={() => setDraft((current) => ({ ...current, recipients: [...current.recipients, newRecipient()] }))}><Plus size={16} /> Add person</button>
              {/* Splits made before the owner was listed have no row for them. */}
              {!draft.recipients.some((row) => row.phone && normalizePhone(row.phone) === ownerPhone) && (
                <button className="split-add-member" type="button" onClick={() => setDraft((current) => ({ ...current, recipients: [{ ...newRecipient(), name: currentUser.name, phone: ownerPhone, status: 'paid' }, ...current.recipients] }))}><Plus size={16} /> Add your share</button>
              )}
            </div>
          </div>

          {selectedId && <p className="split-link-note"><Link2 size={15} /><a href={`/split/${selectedId}`}>Open public payment page</a></p>}
        </form>
        ) : (
          <div className="split-launcher">
            <span className="empty-icon"><Split size={27} /></span>
            <h2>{pages.length ? 'Open a split' : 'Split an expense'}</h2>
            <p>{pages.length ? 'Choose a split to manage shares and record payments.' : 'Add people and their shares, then decide whether to share a payment link.'}</p>
            {!pages.length && <button className="primary-button split-launch-button" type="button" onClick={startNew}><Plus size={19} /> New split</button>}
          </div>
        )}
      </div>
    </section>
  )
}
