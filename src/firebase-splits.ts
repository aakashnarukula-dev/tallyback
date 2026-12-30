import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore'
import { activityDocument } from './firebase-activity'
import { LedgerEntry, normalizePhone, parseIndianMobileNumber, Person } from './data'
import { db } from './firebase'
import { getUpiId, toE164 } from './firebase-ledger'
import { entryOriginalAmount, entryPaidAmount, hasValidMoneyPrecision } from './ledger-calculations'

export type SplitRecipient = {
  id: string
  name: string
  amount: number
  status: 'pending' | 'paid'
  paidAt?: string
  ledgerEntryId?: string
}

export type SplitContact = {
  recipientId: string
  name: string
  phone: string
}

export type SplitPage = {
  id: string
  title: string
  description: string
  active: boolean
  currency: 'INR'
  ownerUid: string
  ownerName: string
  ownerUpiId?: string
  recipients: SplitRecipient[]
  totalAmount: number
  createdAt?: unknown
  updatedAt?: unknown
}

export type SplitDraftRecipient = SplitRecipient & { phone: string }

export type SplitDraft = Omit<SplitPage, 'id' | 'ownerUid' | 'ownerName' | 'ownerUpiId' | 'currency' | 'totalAmount' | 'recipients'> & {
  id?: string
  revision?: unknown
  recipients: SplitDraftRecipient[]
}

function requireDatabase() {
  if (!db) throw new Error('Firebase is not configured.')
  return db
}

export function newRecipient(): SplitDraftRecipient {
  const random = crypto.randomUUID?.().replace(/-/g, '').slice(0, 12) || Math.random().toString(36).slice(2, 14)
  return { id: `member-${random}`, name: '', phone: '', amount: 0, status: 'pending' }
}

export function createSplitId(title: string) {
  const base = title.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 42) || 'shared-expense'
  const suffix = crypto.randomUUID().replace(/-/g, '').slice(0, 16)
  return `${base}-${suffix}`
}

function ledgerId(splitId: string, recipientId: string) {
  return `split-${splitId}-${recipientId}`.slice(0, 180)
}

export function subscribeOwnedSplits(uid: string, onChange: (pages: SplitPage[]) => void, onError: (error: Error) => void) {
  const pagesQuery = query(collection(requireDatabase(), 'splitPages'), where('ownerUid', '==', uid))
  return onSnapshot(pagesQuery, (snapshot) => {
    const pages = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }) as SplitPage)
    pages.sort((a, b) => splitUpdatedAt(b) - splitUpdatedAt(a))
    onChange(pages)
  }, onError)
}

export function subscribePublicSplit(splitId: string, onChange: (page: SplitPage | null) => void, onError: (error: Error) => void) {
  return onSnapshot(doc(requireDatabase(), 'splitPages', splitId), (snapshot) => {
    onChange(snapshot.exists() ? { id: snapshot.id, ...snapshot.data() } as SplitPage : null)
  }, onError)
}

export function subscribeSplitContacts(splitId: string, onChange: (contacts: Record<string, SplitContact>) => void, onError: (error: Error) => void) {
  return onSnapshot(collection(requireDatabase(), 'splitPages', splitId, 'contacts'), (snapshot) => {
    const contacts: Record<string, SplitContact> = {}
    snapshot.forEach((item) => { contacts[item.id] = item.data() as SplitContact })
    onChange(contacts)
  }, onError)
}

function splitUpdatedAt(page: SplitPage) {
  return page.updatedAt instanceof Timestamp ? page.updatedAt.toMillis() : 0
}

function hasShareHistory(entry: LedgerEntry) {
  return entry.status !== 'open' || entry.historyStarted || entry.review || entry.pendingRepaymentId
    || entry.lastRepaymentId || entryPaidAmount(entry) > 0
}

export async function saveSplitPage(draft: SplitDraft, uid: string, owner: Person) {
  const title = draft.title.trim().slice(0, 100)
  if (!title) throw new Error('Give this split a title.')
  if (!draft.recipients.length || draft.recipients.length > 50) throw new Error('Add between 1 and 50 shares.')
  const recipients = draft.recipients.map((row) => {
    const name = row.name.trim().slice(0, 80)
    const phone = parseIndianMobileNumber(row.phone)
    const amount = Number(row.amount)
    if (!name || (row.phone.trim() && !phone) || amount <= 0 || amount > 100000 || !hasValidMoneyPrecision(amount)) {
      throw new Error('Each share needs a name, an amount from ₹0.01 to ₹1,00,000, and a valid Indian mobile number if provided.')
    }
    return { ...row, name, phone, amount }
  })
  const phones = recipients.map((row) => row.phone).filter(Boolean)
  if (new Set(phones).size !== phones.length) throw new Error('Each person can appear only once in a split.')
  const ownerPhone = normalizePhone(owner.phone)
  const database = requireDatabase()
  const splitId = draft.id || createSplitId(title)
  const pageRef = doc(database, 'splitPages', splitId)
  const ownerUpiId = await getUpiId(owner.phone)
  const now = new Date()
  const paidAt = now.toISOString()
  const date = paidAt.slice(0, 10)
  const occasion = title.slice(0, 80)

  await runTransaction(database, async (transaction) => {
    // A new document has no owner in Firestore yet. A freshly generated ID
    // needs only a creation write, which the rules protect against overwrites.
    const existingSnapshot = draft.id ? await transaction.get(pageRef) : null
    const existingPage = existingSnapshot?.data() as SplitPage | undefined
    if (draft.id && existingPage?.ownerUid !== uid) throw new Error('This split is unavailable for your account.')
    if (existingPage?.updatedAt instanceof Timestamp && draft.revision instanceof Timestamp
      && !existingPage.updatedAt.isEqual(draft.revision)) {
      throw new Error('This split changed since you opened it. Reload the latest version before saving.')
    }

    const existingRecipients = new Map((existingPage?.recipients ?? []).map((row) => [row.id, row]))
    const existingEntries = new Map(await Promise.all(
      (existingPage?.recipients ?? []).filter((row) => row.ledgerEntryId && row.status !== 'paid').map(async (row) => {
        const snapshot = await transaction.get(doc(database, 'ledgerEntries', row.ledgerEntryId!))
        if (!snapshot.exists()) throw new Error(`The due for ${row.name} could not be found.`)
        return [row.id, { id: snapshot.id, ...snapshot.data() } as LedgerEntry] as const
      }),
    ))
    const withdrawn = (existingPage?.recipients ?? []).filter((row) => {
      const entry = existingEntries.get(row.id)
      const replacement = recipients.find((candidate) => candidate.id === row.id)
      return entry && (!replacement || replacement.phone !== normalizePhone(entry.borrower.phone))
    })
    if (withdrawn.length > 15) {
      throw new Error('Save up to 15 linked mobile number corrections or removals at a time.')
    }
    const nextRecipients: SplitRecipient[] = []

    for (const row of recipients) {
      const existing = existingRecipients.get(row.id)
      const currentEntry = existingEntries.get(row.id)
      const wasReassigned = currentEntry && normalizePhone(currentEntry.borrower.phone) !== row.phone
      if (wasReassigned && hasShareHistory(currentEntry)) {
        throw new Error(`${row.name}'s mobile number is locked because there is payment or review history.`)
      }
      const id = wasReassigned ? newRecipient().id : row.id
      const ownShare = row.phone === ownerPhone
      if (existing?.status === 'paid' && !ownShare && existing.amount !== row.amount) {
        throw new Error(`${row.name}'s paid amount is locked.`)
      }
      const alreadyPaid = ownShare || existing?.status === 'paid'
      const entryId = !wasReassigned && existing?.ledgerEntryId
        ? existing.ledgerEntryId
        : row.phone && !alreadyPaid ? ledgerId(splitId, id) : undefined
      const next: SplitRecipient = {
        id,
        name: row.name,
        amount: row.amount,
        status: alreadyPaid ? 'paid' : 'pending',
        ...(alreadyPaid ? { paidAt: existing?.paidAt || paidAt } : {}),
        ...(entryId ? { ledgerEntryId: entryId } : {}),
      }
      nextRecipients.push(next)

      const contactRef = doc(database, 'splitPages', splitId, 'contacts', id)
      if (row.phone) {
        transaction.set(contactRef, { recipientId: id, name: row.name, phone: toE164(row.phone), updatedAt: serverTimestamp() })
      } else if (existing && !wasReassigned) {
        transaction.delete(contactRef)
      }

      if (!entryId || alreadyPaid) continue
      const entry = wasReassigned ? undefined : currentEntry
      const paidAmount = entry ? entryPaidAmount(entry) : 0
      if (row.amount <= paidAmount) throw new Error(`${row.name}'s share must exceed the amount already paid.`)
      if (entry && entry.amount === row.amount && entry.occasion === occasion
        && entry.lender.name === owner.name && entry.borrower.name === row.name) continue
      if (entry?.review || entry?.pendingRepaymentId) throw new Error(`Resolve ${row.name}'s pending request before changing their share.`)
      const lender = { name: owner.name, phone: toE164(owner.phone) }
      const borrower = { name: row.name, phone: toE164(row.phone) }
      const status = paidAmount > 0 ? 'partially_paid' : 'open'
      const remainingAmount = Math.round((row.amount - paidAmount) * 100) / 100
      const entryData = {
        lender, borrower,
        lenderPhone: lender.phone,
        borrowerPhone: borrower.phone,
        participantPhones: [lender.phone, borrower.phone],
        amount: row.amount,
        originalAmount: row.amount,
        paidAmount,
        remainingAmount,
        occasion,
        method: entry?.method ?? 'Personal funds' as const,
        date: entry?.date ?? date,
        status,
        createdBy: uid,
        updatedAt: serverTimestamp(),
        ...(entry ? { splitEditedAt: serverTimestamp() } : { createdAt: serverTimestamp(), historyStarted: false }),
      } as const
      transaction.set(doc(database, 'ledgerEntries', entryId), entryData, { merge: Boolean(entry) })
      // Activity reads creation and edit timestamps from the split's due rows.
      // Separate event writes need extra rule lookups for every participant.
    }

    for (const old of existingRecipients.values()) {
      if (nextRecipients.some((row) => row.id === old.id)) continue
      if (old.status === 'paid') throw new Error(`${old.name}'s paid share must stay in the split.`)
      const entry = existingEntries.get(old.id)
      if (entry && hasShareHistory(entry)) throw new Error(`${old.name}'s share has payment or review history and cannot be removed.`)
      transaction.delete(doc(database, 'splitPages', splitId, 'contacts', old.id))
      if (entry) transaction.delete(doc(database, 'ledgerEntries', entry.id))
    }

    transaction.set(pageRef, {
      title,
      description: draft.description.trim().slice(0, 280),
      active: draft.active,
      currency: 'INR',
      ownerUid: uid,
      ownerName: owner.name,
      ownerUpiId: ownerUpiId || deleteField(),
      recipients: nextRecipients,
      totalAmount: nextRecipients.reduce((paise, row) => paise + Math.round(row.amount * 100), 0) / 100,
      updatedAt: serverTimestamp(),
      ...(existingPage ? {} : { createdAt: serverTimestamp() }),
    }, { merge: true })
  })
  return splitId
}

export async function markSplitRecipientPaid(splitId: string, recipientId: string, uid: string) {
  const database = requireDatabase()
  const pageRef = doc(database, 'splitPages', splitId)
  await runTransaction(database, async (transaction) => {
    const snapshot = await transaction.get(pageRef)
    if (!snapshot.exists()) throw new Error('This split no longer exists.')
    const page = snapshot.data() as SplitPage
    if (page.ownerUid !== uid) throw new Error('Only the split owner can record an offline payment.')
    const recipient = page.recipients.find((row) => row.id === recipientId)
    if (!recipient) throw new Error('This person is no longer in the split.')
    if (recipient.status === 'paid') return
    const entryRef = recipient.ledgerEntryId ? doc(database, 'ledgerEntries', recipient.ledgerEntryId) : null
    const entrySnapshot = entryRef ? await transaction.get(entryRef) : null
    if (entryRef && !entrySnapshot?.exists()) throw new Error('This share’s due could not be found.')
    const paidAt = new Date().toISOString()
    transaction.update(pageRef, {
      recipients: page.recipients.map((row) => row.id === recipientId ? { ...row, status: 'paid', paidAt } : row),
      updatedAt: serverTimestamp(),
    })
    if (entryRef && entrySnapshot?.exists()) {
      const entry = { id: entrySnapshot.id, ...entrySnapshot.data() } as LedgerEntry
      if (entry.review || entry.pendingRepaymentId) throw new Error('Resolve the pending request before recording another payment.')
      const originalAmount = entryOriginalAmount(entry)
      const remainingAmount = Math.max(0, originalAmount - entryPaidAmount(entry))
      transaction.update(entryRef, {
        originalAmount,
        paidAmount: originalAmount,
        remainingAmount: 0,
        status: 'paid',
        settledAt: paidAt,
        updatedAt: serverTimestamp(),
      })
      const activity = activityDocument(
        { ...entry, originalAmount, paidAmount: originalAmount, remainingAmount: 0, status: 'paid' },
        uid,
        entry.lender,
        'due_marked_paid',
        entry.id,
        { amount: remainingAmount, status: 'paid' },
      )
      transaction.set(activity.ref, activity.data)
    }
  })
}

export async function setSplitActive(splitId: string, active: boolean) {
  await updateDoc(doc(requireDatabase(), 'splitPages', splitId), {
    active,
    updatedAt: serverTimestamp(),
    redirectTo: deleteField(),
  })
}
