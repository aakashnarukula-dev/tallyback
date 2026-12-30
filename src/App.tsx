import type { Connection as GmailConnection, AccountSettings } from './gmail/client'
import type { Import as GmailImport } from './gmail/Review'
import Privacy from './gmail/Privacy'
import { type CSSProperties, ChangeEvent, FormEvent, lazy, Suspense, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ConfirmationResult,
  onAuthStateChanged,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  signOut as signOutOfFirebase,
  User,
} from 'firebase/auth'
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Bell,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Contact,
  CreditCard,
  Flag,
  History,
  Image as ImageIcon,
  ImagePlus,
  Landmark,
  LoaderCircle,
  LogOut,
  Mail,
  Pencil,
  Plus,
  ReceiptText,
  Search,
  ShieldCheck,
  Split,
  Smartphone,
  Trash2,
  WalletCards,
  X,
} from 'lucide-react'
import {
  LedgerActivity,
  getSplitLedgerReference,
  LedgerEntry,
  LedgerReview,
  LedgerReviewRecord,
  normalizePhone,
  parseIndianMobileNumber,
  PaymentScreenshot,
  PaymentMethod,
  Person,
  RepaymentRequest,
  SavedContact,
} from './data'
import { signOutAllDevices } from './auth-session'
import { auth, isFirebaseConfigured } from './firebase'
import {
  createEntry as createFirebaseEntry,
  deleteEntry as deleteFirebaseEntry,
  getUpiId,
  getUserProfile,
  saveUpiId,
  saveUserProfile,
  subscribeToEntries,
  syncParticipantName,
  toE164,
  updateEntry as updateFirebaseEntry,
} from './firebase-ledger'
import {
  canPickDeviceContacts,
  deleteContact as deleteFirebaseContact,
  pickDeviceContacts,
  saveContact,
  saveContacts,
  subscribeToContacts,
} from './firebase-contacts'
import {
  createReviewRequest,
  resolveReviewRequest,
  ReviewDraft,
  subscribeToReviewRecords,
} from './firebase-reviews'
import { subscribeToActivities } from './firebase-activity'
import {
  createRepaymentRequest,
  recordLenderPayment,
  recordLenderPayments,
  RepaymentDraft,
  resolveRepaymentRequest,
  subscribeToRepaymentRequests,
} from './firebase-repayments'
import {
  acceptedScreenshotTypes,
  deletePaymentScreenshots,
  loadPaymentScreenshot,
  MAX_PAYMENT_SCREENSHOTS,
  MAX_SCREENSHOT_SIZE,
  uploadPaymentScreenshots,
} from './firebase-storage'
import {
  canAttemptAutomaticTruecaller,
  ensureTruecallerLedgerClaim,
  prepareTruecaller,
  signInWithTruecaller,
  TruecallerInit,
} from './truecaller'
import {
  allocateBulkPayment,
  canonicalEntryStatus,
  entryOriginalAmount,
  entryPaidAmount,
  entryRemainingAmount,
  hasValidMoneyPrecision,
  isPaidEntry,
  outstandingTotals,
  sortLedgerEntriesOldestFirst,
} from './ledger-calculations'
import { money } from './currency'
import { UpiPayPanel } from './UpiPayPanel'
import { SkeletonBar, SkeletonList } from './Skeleton'
import { isValidUpiId, normalizeUpiId } from './upi'
import { splitIdFromEditorPath } from './routes'

type Direction = 'receivable' | 'payable'
type View = 'ledger' | 'activity' | 'splits'

const SPLITS_ENABLED = true

const VIEW_PATHS: Record<View, string> = { ledger: '/dues', splits: '/splits', activity: '/activity' }

export function viewFromPath(pathname: string): View {
  const path = pathname.replace(/\/+$/, '').toLowerCase()
  if ((path === '/splits' || splitIdFromEditorPath(path)) && SPLITS_ENABLED) return 'splits'
  if (path === '/activity') return 'activity'
  return 'ledger'
}

type ContactSummary = {
  person: Person
  total: number
  openCount: number
  pendingCount: number
  entries: LedgerEntry[]
}

export function shouldShowContactSummary(
  summary: Pick<ContactSummary, 'entries'>,
  direction: Direction,
  isSavedContact: boolean,
) {
  return (direction === 'receivable' && isSavedContact) || summary.entries.length > 0
}

export function canDeleteContactSummary(summary: Pick<ContactSummary, 'entries'>) {
  return summary.entries.length === 0
}

const SplitPublicPage = lazy(() => import('./SplitPublicPage'))
const SplitWorkspace = lazy(() => import('./SplitWorkspace'))

type ReviewSubmissionDraft = Omit<ReviewDraft, 'proofScreenshots'> & {
  proofFiles: File[]
}

type RepaymentSubmissionDraft = Omit<RepaymentDraft, 'proofScreenshots'> & {
  proofFiles: File[]
}

type ActivityItem =
  | { id: string; timestamp: number; kind: 'activity'; activity: LedgerActivity }
  | { id: string; timestamp: number; kind: 'entry'; entry: LedgerEntry }
  | { id: string; timestamp: number; kind: 'review-request' | 'review-resolution'; review: LedgerReviewRecord }
  | { id: string; timestamp: number; kind: 'repayment-request' | 'repayment-resolution'; repayment: RepaymentRequest }

const PROFILE_NAME_PLACEHOLDERS = new Set(['', 'tallyback member', 'my account'])
let dismissLayerSequence = 0

export function hasProfileName(name?: string | null) {
  return !PROFILE_NAME_PLACEHOLDERS.has(name?.trim().toLowerCase() ?? '')
}

export function useBrowserBackDismiss(onDismiss: () => void) {
  const onDismissRef = useRef(onDismiss)
  const mountedRef = useRef(false)
  const [layerId] = useState(() => `tallyback-dismiss-layer-${Date.now()}-${dismissLayerSequence += 1}`)

  onDismissRef.current = onDismiss

  useEffect(() => {
    mountedRef.current = true
    const currentState = window.history.state && typeof window.history.state === 'object'
      ? window.history.state
      : {}

    if (window.history.state?.tallyBackDismissLayer !== layerId) {
      window.history.pushState(
        { ...currentState, tallyBackDismissLayer: layerId },
        '',
        window.location.href,
      )
    }

    const closeOnBack = () => {
      if (window.history.state?.tallyBackDismissLayer === layerId) return
      onDismissRef.current()
    }

    window.addEventListener('popstate', closeOnBack)

    return () => {
      mountedRef.current = false
      window.removeEventListener('popstate', closeOnBack)

      queueMicrotask(() => {
        if (!mountedRef.current && window.history.state?.tallyBackDismissLayer === layerId) {
          window.history.back()
        }
      })
    }
  }, [layerId])
}

export function useEscapeDismiss(onDismiss: () => void, disabled = false) {
  const onDismissRef = useRef(onDismiss)
  const disabledRef = useRef(disabled)

  onDismissRef.current = onDismiss
  disabledRef.current = disabled

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      event.stopPropagation()
      if (!disabledRef.current) onDismissRef.current()
    }

    // Document capture runs before lower-sheet bubble handlers, but after
    // window-capture overlays such as DatePicker. Escape closes top layer only.
    document.addEventListener('keydown', closeOnEscape, true)
    return () => document.removeEventListener('keydown', closeOnEscape, true)
  }, [])
}

function timestampMillis(value: unknown) {
  if (value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    return (value as { toMillis: () => number }).toMillis()
  }
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : 0
}

const shortDate = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

const dateTime = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

const methodIcons: Record<PaymentMethod, typeof CreditCard> = {
  UPI: Smartphone,
  'Credit card': CreditCard,
  Cash: Banknote,
  'Bank transfer': Landmark,
  'Personal funds': WalletCards,
}

const methods: PaymentMethod[] = [
  'UPI',
  'Credit card',
  'Cash',
  'Bank transfer',
  'Personal funds',
]

type MethodOption = { method: PaymentMethod; label: string; hint?: string }

const dueMethodOptions: MethodOption[] = methods.map((method) => ({ method, label: method }))

// A repayment is not always money handed over: the lender may have spent the
// borrower's card or money on something, which still comes off the due.
const repaymentMethodOptions: Record<'record' | 'request', MethodOption[]> = {
  record: [
    { method: 'UPI', label: 'UPI', hint: 'They sent it by UPI' },
    { method: 'Bank transfer', label: 'Bank transfer', hint: 'They sent it to your bank' },
    { method: 'Cash', label: 'Cash', hint: 'They handed you cash' },
    { method: 'Credit card', label: 'Used their card', hint: 'You bought something on their card' },
    { method: 'Personal funds', label: 'Used their money', hint: 'Their money paid for something of yours' },
  ],
  request: [
    { method: 'UPI', label: 'UPI', hint: 'I sent it by UPI' },
    { method: 'Bank transfer', label: 'Bank transfer', hint: 'I sent it to your bank' },
    { method: 'Cash', label: 'Cash', hint: 'I handed you cash' },
    { method: 'Credit card', label: 'You used my card', hint: 'You bought something on my card' },
    { method: 'Personal funds', label: 'I paid for you', hint: 'My money paid for something of yours' },
  ],
}

const today = () => {
  const value = new Date()
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const calendarMonth = new Intl.DateTimeFormat('en-IN', {
  month: 'long',
  year: 'numeric',
})

const calendarDayLabel = new Intl.DateTimeFormat('en-IN', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
})

function parseCalendarDate(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(year, month - 1, day)
}

function calendarDateValue(value: Date) {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function DatePicker({ value, onChange, max }: { value: string; onChange: (value: string) => void; max?: string }) {
  const selectedDate = parseCalendarDate(value)
  const [open, setOpen] = useState(false)
  const [visibleMonth, setVisibleMonth] = useState(
    () => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
  )
  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    setVisibleMonth(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1))
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(false)
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
    window.addEventListener('keydown', closeOnEscape, true)
    requestAnimationFrame(() => dialogRef.current?.focus())
    return () => window.removeEventListener('keydown', closeOnEscape, true)
  }, [open, value])

  const monthStart = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), 1)
  const gridStart = new Date(monthStart)
  gridStart.setDate(1 - monthStart.getDay())
  const daysInGrid = Array.from({ length: 42 }, (_, index) => {
    const day = new Date(gridStart)
    day.setDate(gridStart.getDate() + index)
    return day
  })
  const todayValue = today()

  function closePicker() {
    setOpen(false)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }

  function chooseDate(day: Date) {
    const nextValue = calendarDateValue(day)
    if (max && nextValue > max) return
    onChange(nextValue)
    closePicker()
  }

  const nextMonthValue = calendarDateValue(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1))

  return (
    <>
      <button
        ref={triggerRef}
        className="date-picker-trigger"
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span>{selectedDate.toLocaleDateString('en-GB')}</span>
        <CalendarDays size={17} aria-hidden="true" />
      </button>
      {open ? createPortal(
        <div className="date-picker-layer" role="presentation" onPointerDown={(event) => {
          if (event.target === event.currentTarget) closePicker()
        }}>
          <div
            ref={dialogRef}
            className="date-picker-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Choose date"
            tabIndex={-1}
          >
            <div className="date-picker-header">
              <strong>{calendarMonth.format(visibleMonth)}</strong>
              <div>
                <button
                  type="button"
                  aria-label="Previous month"
                  onClick={() => setVisibleMonth(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() - 1, 1))}
                ><ChevronLeft size={18} /></button>
                <button
                  type="button"
                  aria-label="Next month"
                  disabled={Boolean(max && nextMonthValue > max)}
                  onClick={() => setVisibleMonth(new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1))}
                ><ChevronRight size={18} /></button>
              </div>
            </div>
            <div className="date-picker-weekdays" aria-hidden="true">
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => <span key={`${day}-${index}`}>{day}</span>)}
            </div>
            <div className="date-picker-grid">
              {daysInGrid.map((day) => {
                const dayValue = calendarDateValue(day)
                const outsideMonth = day.getMonth() !== visibleMonth.getMonth()
                return (
                  <button
                    type="button"
                    key={dayValue}
                    className={`${outsideMonth ? 'outside' : ''} ${dayValue === value ? 'selected' : ''} ${dayValue === todayValue ? 'today' : ''}`}
                    aria-label={calendarDayLabel.format(day)}
                    aria-pressed={dayValue === value}
                    disabled={Boolean(max && dayValue > max)}
                    onClick={() => chooseDate(day)}
                  >{day.getDate()}</button>
                )
              })}
            </div>
            <div className="date-picker-footer">
              <button type="button" onClick={() => chooseDate(new Date())}>Today</button>
              <button type="button" onClick={closePicker}>Cancel</button>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  )
}

function MethodPicker({ value, onChange, disabled, options = dueMethodOptions }: { value: PaymentMethod; onChange: (value: PaymentMethod) => void; disabled?: boolean; options?: MethodOption[] }) {
  const [open, setOpen] = useState(false)
  const selectedIndex = Math.max(0, options.findIndex((option) => option.method === value))
  const [activeIndex, setActiveIndex] = useState(selectedIndex)
  const [position, setPosition] = useState<CSSProperties>({})
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const SelectedIcon = methodIcons[value]
  const selectedLabel = options[selectedIndex]?.label ?? value

  useEffect(() => {
    if (!open) return
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect()
      if (!rect) return
      const listHeight = options.length * (options.some((option) => option.hint) ? 52 : 44) + 14
      const below = window.innerHeight - rect.bottom
      const flip = below < listHeight + 12 && rect.top > below
      const width = Math.min(Math.max(rect.width, options.some((option) => option.hint) ? 260 : 210), window.innerWidth - 24)
      setPosition({
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
        width,
        ...(flip ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
      })
    }
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target as Node
      if (listRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(false)
      requestAnimationFrame(() => triggerRef.current?.focus())
    }
    place()
    window.addEventListener('keydown', closeOnEscape, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    window.addEventListener('pointerdown', closeOnOutside, true)
    requestAnimationFrame(() => listRef.current?.focus())
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('pointerdown', closeOnOutside, true)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [open])

  function openList() {
    if (disabled) return
    setActiveIndex(selectedIndex)
    setOpen(true)
  }

  function closeList() {
    setOpen(false)
    requestAnimationFrame(() => triggerRef.current?.focus())
  }

  function choose(method: PaymentMethod) {
    onChange(method)
    closeList()
  }

  function onListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') setActiveIndex((index) => (index + 1) % options.length)
    else if (event.key === 'ArrowUp') setActiveIndex((index) => (index - 1 + options.length) % options.length)
    else if (event.key === 'Home') setActiveIndex(0)
    else if (event.key === 'End') setActiveIndex(options.length - 1)
    else if (event.key === 'Enter' || event.key === ' ') choose(options[activeIndex].method)
    else if (event.key === 'Tab') {
      setOpen(false)
      return
    } else return
    event.preventDefault()
  }

  return (
    <>
      <button
        ref={triggerRef}
        className={`method-picker-trigger${open ? ' open' : ''}`}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => (open ? closeList() : openList())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            openList()
          }
        }}
      >
        <span className="method-picker-icon"><SelectedIcon size={15} aria-hidden="true" /></span>
        <span className="method-picker-label">{selectedLabel}</span>
        <ChevronDown className="method-picker-chevron" size={16} aria-hidden="true" />
      </button>
      {open ? createPortal(
        <div
          ref={listRef}
          className="method-picker-list"
          role="listbox"
          aria-label="Payment method"
          aria-activedescendant={`method-option-${activeIndex}`}
          tabIndex={-1}
          style={position}
          onKeyDown={onListKeyDown}
        >
          {options.map(({ method, label, hint }, index) => {
            const Icon = methodIcons[method]
            return (
              <div
                key={method}
                id={`method-option-${index}`}
                className={`method-picker-option${index === activeIndex ? ' active' : ''}${method === value ? ' selected' : ''}`}
                role="option"
                aria-selected={method === value}
                onPointerEnter={() => setActiveIndex(index)}
                onClick={() => choose(method)}
              >
                <span className="method-picker-icon"><Icon size={15} aria-hidden="true" /></span>
                <span className="method-picker-text">
                  <span>{label}</span>
                  {hint ? <small>{hint}</small> : null}
                </span>
                {method === value ? <Check className="method-picker-check" size={15} aria-hidden="true" /> : null}
              </div>
            )
          })}
        </div>,
        document.body,
      ) : null}
    </>
  )
}

const avatarPalettes = [
  { background: '#dfe7ff', shirt: '#5963d9', hair: '#29324b', skin: '#f4c7a1' },
  { background: '#ffe8bd', shirt: '#d66a55', hair: '#52372c', skin: '#d99b72' },
  { background: '#d9f3e7', shirt: '#33816d', hair: '#252b36', skin: '#8f5c42' },
  { background: '#f2ddf6', shirt: '#8856a7', hair: '#683c2e', skin: '#f0b98f' },
  { background: '#dff2f7', shirt: '#287a96', hair: '#1f2937', skin: '#c9825d' },
  { background: '#f7dfdf', shirt: '#b94c64', hair: '#47352f', skin: '#6f422f' },
]

function avatarSeed(person: Person) {
  const source = normalizePhone(person.phone) || person.name
  let value = 2166136261
  for (const character of source) {
    value ^= character.charCodeAt(0)
    value = Math.imul(value, 16777619)
  }
  return value >>> 0
}

function CartoonAvatar({ person }: { person: Person }) {
  const seed = avatarSeed(person)
  const palette = avatarPalettes[seed % avatarPalettes.length]
  const hairStyle = seed % 4
  const wearsGlasses = seed % 3 === 0
  const smiles = seed % 2 === 0

  return (
    <svg viewBox="0 0 64 64" focusable="false">
      <rect width="64" height="64" rx="32" fill={palette.background} />
      <path d="M10 64c1-13 9-20 22-20s21 7 22 20" fill={palette.shirt} />
      <circle cx="15.5" cy="29" r="5" fill={palette.skin} />
      <circle cx="48.5" cy="29" r="5" fill={palette.skin} />
      <path d="M17 27c0-12 6-19 15-19s15 7 15 19v7c0 10-6 17-15 17s-15-7-15-17Z" fill={palette.skin} />
      {hairStyle === 0 ? <path d="M16 29c0-14 7-22 17-22 8 0 14 5 16 14-5-1-9-4-12-8-4 6-11 10-21 11Z" fill={palette.hair} /> : null}
      {hairStyle === 1 ? <path d="M16 30c-1-13 5-23 17-23 11 0 16 8 16 20-4-6-7-9-13-12-3 6-10 10-20 11Z" fill={palette.hair} /> : null}
      {hairStyle === 2 ? <><circle cx="43" cy="10" r="7" fill={palette.hair} /><path d="M16 28c0-13 7-21 17-21 8 0 13 5 16 14-8 0-14-3-18-8-3 5-8 9-15 11Z" fill={palette.hair} /></> : null}
      {hairStyle === 3 ? <path d="M15 29c0-15 6-22 17-22 12 0 18 8 17 23l-4-2c-1-8-5-12-13-14-3 6-8 10-17 12Z" fill={palette.hair} /> : null}
      <circle cx="26" cy="30" r="1.7" fill="#252b36" />
      <circle cx="38" cy="30" r="1.7" fill="#252b36" />
      <circle cx="22" cy="36" r="2" fill="#e99387" opacity="0.5" />
      <circle cx="42" cy="36" r="2" fill="#e99387" opacity="0.5" />
      {wearsGlasses ? <g fill="none" stroke="#48536b" strokeWidth="1.5"><circle cx="25" cy="30" r="5" /><circle cx="39" cy="30" r="5" /><path d="M30 30h4" /></g> : null}
      <path d={smiles ? 'M27 39c2.6 3 7.4 3 10 0' : 'M28 40c2.4-1.5 5.6-1.5 8 0'} fill="none" stroke="#7c4038" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function Avatar({ person, size = 'md' }: { person: Person; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span
      className={`avatar avatar-${size}`}
      aria-hidden="true"
    >
      <CartoonAvatar person={person} />
    </span>
  )
}

function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <span />
      <span />
    </div>
  )
}

function formatPhone(phone: string) {
  const clean = normalizePhone(phone)
  return clean.length === 10 ? clean : phone
}

export function authErrorMessage(error: unknown) {
  const { code, message } = firebaseErrorDetails(error)
  if (/BILLING_NOT_ENABLED|BILLING_ACCOUNT_REQUIRED/.test(message) || code === 'auth/billing-not-enabled') {
    return 'SMS sign-in is unavailable because billing is disconnected. Try Truecaller on Android or try again later.'
  }
  switch (code) {
    case 'auth/invalid-verification-code': return 'That code is incorrect. Check the SMS and try again.'
    case 'auth/code-expired':
    case 'auth/session-expired': return 'This code has expired. Request a new one.'
    case 'auth/too-many-requests': return 'Too many attempts. Wait a few minutes before trying again.'
    case 'auth/invalid-phone-number': return 'Enter a valid Indian mobile number.'
    case 'auth/quota-exceeded': return 'The SMS limit has been reached. Try again later.'
    case 'auth/operation-not-allowed': return 'SMS sign-in is currently unavailable. Try again later.'
    case 'auth/captcha-check-failed':
    case 'auth/invalid-app-credential':
    case 'auth/missing-app-credential': return 'The security check failed. Reload this page and try again.'
    case 'auth/unauthorized-domain': return 'Open tally-back.web.app to sign in.'
    case 'auth/network-request-failed': return 'Could not reach Firebase. Check your connection and try again.'
    default: return 'Could not complete sign-in. Try again in a moment.'
  }
}

function firebaseErrorDetails(error: unknown) {
  if (!error || typeof error !== 'object') return { code: '', message: String(error) }
  const firebaseError = error as { code?: unknown; message?: unknown }
  return {
    code: typeof firebaseError.code === 'string' ? firebaseError.code : '',
    message: typeof firebaseError.message === 'string' ? firebaseError.message : String(error),
  }
}

function actionableFirebaseError(error: unknown, fallback: string) {
  const { code, message } = firebaseErrorDetails(error)
  if (message && !message.startsWith('FirebaseError:') && !message.includes('Missing or insufficient permissions')) {
    return message
  }
  if (code === 'storage/unauthenticated' || code === 'auth/id-token-expired' || code === 'auth/user-token-expired') {
    return 'Access expired. Sign in again, then retry.'
  }
  if (code === 'storage/unauthorized') return 'Screenshot access denied. Refresh this due and retry.'
  if (code === 'permission-denied') return 'Payment update was denied. Refresh this due and confirm the signed-in account.'
  if (code === 'storage/retry-limit-exceeded' || code === 'unavailable') return 'Connection interrupted. Check internet and retry.'
  if (code === 'storage/quota-exceeded' || code === 'resource-exhausted') return 'Upload limit reached. Try again later.'
  return fallback
}

async function getAuthenticatedPhone(user: User, forceRefresh = false) {
  const { claims } = await user.getIdTokenResult(forceRefresh)
  const phone = claims.phone_number ?? claims.verifiedPhone
  return typeof phone === 'string' && /^\+91[0-9]{10}$/.test(phone) ? phone : ''
}

function LoginScreen() {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [confirmation, setConfirmation] = useState<ConfirmationResult | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [truecallerWorking, setTruecallerWorking] = useState(false)
  const [truecaller, setTruecaller] = useState<TruecallerInit | null>(null)
  const [resendAt, setResendAt] = useState(0)
  const [now, setNow] = useState(0)
  const truecallerController = useRef<AbortController | null>(null)
  const otpController = useRef<AbortController | null>(null)
  const verifier = useRef<RecaptchaVerifier | null>(null)
  const verificationAttempt = useRef('')
  const cooldown = Math.max(0, Math.ceil((resendAt - now) / 1000))

  useEffect(() => {
    if (!auth || !canAttemptAutomaticTruecaller()) return
    let mounted = true
    void prepareTruecaller().then((prepared) => { if (mounted) setTruecaller(prepared) })
    return () => { mounted = false }
  }, [])

  useEffect(() => () => {
    truecallerController.current?.abort()
    otpController.current?.abort()
    verifier.current?.clear()
    verifier.current = null
  }, [])

  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [cooldown])

  async function activateTruecaller() {
    if (!truecaller || working || truecallerWorking) return
    const controller = new AbortController()
    truecallerController.current = controller
    setError('')
    setTruecallerWorking(true)
    try {
      const result = await signInWithTruecaller({ prepared: truecaller, signal: controller.signal })
      if (!result && !controller.signal.aborted) setError('Truecaller did not open. You can get a code by SMS.')
    } catch {
      if (!controller.signal.aborted) setError('Truecaller sign-in could not finish. You can get a code by SMS.')
    } finally {
      if (!controller.signal.aborted) {
        setTruecallerWorking(false)
        void prepareTruecaller().then((prepared) => { if (!controller.signal.aborted) setTruecaller(prepared) })
      }
    }
  }

  useEffect(() => {
    if (working || !confirmation || code.length !== 6 || verificationAttempt.current === code) return
    verificationAttempt.current = code
    setError('')
    setWorking(true)
    void confirmation.confirm(code).catch((verificationError) => {
      setError(authErrorMessage(verificationError))
    }).finally(() => setWorking(false))
  }, [code, confirmation, working])

  function changeCode(nextCode: string) {
    const normalizedCode = nextCode.replace(/[^0-9]/g, '').slice(0, 6)
    if (normalizedCode.length === 6) otpController.current?.abort()
    verificationAttempt.current = ''
    setError('')
    setCode(normalizedCode)
  }

  async function sendCode() {
    if (working || cooldown) return
    const requestedPhone = parseIndianMobileNumber(phone)
    setError('')
    truecallerController.current?.abort()
    setTruecallerWorking(false)
    if (!requestedPhone) {
      setError('Enter a valid 10-digit Indian mobile number.')
      return
    }
    if (!auth) {
      setError('Firebase sign-in is unavailable.')
      return
    }

    setWorking(true)
    otpController.current?.abort()
    otpController.current = null
    if ('OTPCredential' in window && navigator.credentials) {
      const controller = new AbortController()
      otpController.current = controller
      void navigator.credentials.get({
        otp: { transport: ['sms'] },
        signal: controller.signal,
      } as CredentialRequestOptions & { otp: { transport: ['sms'] }; signal: AbortSignal })
        .then((credential) => {
          const smsCode = (credential as (Credential & { code?: string }) | null)?.code
          if (smsCode && !controller.signal.aborted) changeCode(smsCode)
        })
        .catch(() => {})
    }

    try {
      setCode('')
      verificationAttempt.current = ''
      const currentVerifier = verifier.current ?? new RecaptchaVerifier(auth, 'recaptcha-container', { size: 'invisible' })
      verifier.current = currentVerifier
      const result = await signInWithPhoneNumber(auth, toE164(requestedPhone), currentVerifier)
      const sentAt = Date.now()
      setPhone(requestedPhone)
      setConfirmation(result)
      setNow(sentAt)
      setResendAt(sentAt + 30_000)
    } catch (signInError) {
      otpController.current?.abort()
      verifier.current?.clear()
      verifier.current = null
      setError(authErrorMessage(signInError))
    } finally {
      setWorking(false)
    }
  }

  function editNumber() {
    otpController.current?.abort()
    setConfirmation(null)
    setCode('')
    setError('')
    setResendAt(0)
    verificationAttempt.current = ''
  }

  return (
    <main className="login-page">
      <div className="login-layout">
        <section className="login-story" aria-label="About TallyBack">
          <div className="brand"><BrandMark /><span>TallyBack</span></div>
          <div className="login-story-copy">
            <h1>Shared expenses,<br />clear balances.</h1>
            <p>Track what you owe, split expenses, and see when friends pay you back.</p>
          </div>
          <div className="login-feature-list">
            <div><ReceiptText size={22} /><span><strong>Dues</strong><small>See what you owe and what you’re owed.</small></span></div>
            <div><Split size={22} /><span><strong>Splits</strong><small>Share expenses and track each person’s share.</small></span></div>
            <div><ShieldCheck size={22} /><span><strong>Private ledgers</strong><small>Sign in with the number used on your dues.</small></span></div>
          </div>
        </section>

        <section className="login-form-panel" aria-label="Sign in">
          <form className="login-form" onSubmit={(event) => { event.preventDefault(); if (!confirmation) void sendCode() }} aria-busy={working}>
            <div className="mobile-brand"><BrandMark /><span>TallyBack</span></div>
            <div className="login-form-icon"><Smartphone size={27} aria-hidden="true" /></div>
            <h2>{confirmation ? 'Enter your code' : 'Sign in to TallyBack'}</h2>
            <p className="login-subtitle">
              {confirmation
                ? `We sent a 6-digit code to +91 ${phone.slice(0, 5)} ${phone.slice(5)}.`
                : 'Use your Indian mobile number to open your shared ledger.'}
            </p>
            {confirmation ? (
              <label>
                Verification code
                <input
                  value={code}
                  onChange={(event) => changeCode(event.target.value)}
                  placeholder="000000"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  disabled={working}
                  aria-describedby={error ? 'login-error' : 'otp-help'}
                  aria-invalid={Boolean(error)}
                />
                <span id="otp-help" className="field-help" role="status">{working ? 'Verifying…' : 'Verification starts after 6 digits.'}</span>
              </label>
            ) : (
              <label>
                Mobile number
                <div className="phone-input">
                  <span>+91</span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(event) => { setPhone(event.target.value.slice(0, 26)); setError('') }}
                    placeholder="98765 43210"
                    inputMode="tel"
                    autoComplete="tel-national"
                    disabled={working}
                    aria-describedby={error ? 'login-error' : undefined}
                    aria-invalid={Boolean(error)}
                  />
                </div>
              </label>
            )}
            {error && <p className="form-error" id="login-error" role="alert">{error}</p>}
            <div className="login-actions">
              {confirmation ? (
                <>
                  <button className="secondary-button" type="button" onClick={editNumber} disabled={working}>Change number</button>
                  <button className="secondary-button" type="button" onClick={() => void sendCode()} disabled={working || cooldown > 0}>
                    {cooldown ? `Resend in ${cooldown}s` : 'Resend code'}
                  </button>
                </>
              ) : (
                <button className="primary-button login-button" type="submit" disabled={working}>
                  {working ? <LoaderCircle className="spin" size={18} /> : null}{working ? 'Sending…' : 'Text me a code'}
                </button>
              )}
            </div>
            {truecaller && !confirmation && (
              <button className="secondary-button login-button" type="button" onClick={() => void activateTruecaller()} disabled={working || truecallerWorking}>
                {truecallerWorking ? 'Waiting for Truecaller…' : 'Continue with Truecaller'}
              </button>
            )}
            <small>Optional Gmail payment suggestions • <a href="/privacy">Privacy</a></small>
            <div id="recaptcha-container" />
          </form>
        </section>
      </div>
    </main>
  )
}

export function RequiredNameModal({ onSave }: { onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    window.history.pushState({ ...window.history.state, tallyBackRequiredName: true }, '', window.location.href)

    const keepOpenOnBack = () => {
      window.history.pushState({ ...window.history.state, tallyBackRequiredName: true }, '', window.location.href)
    }
    const blockEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    window.addEventListener('popstate', keepOpenOnBack)
    window.addEventListener('keydown', blockEscape, true)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('popstate', keepOpenOnBack)
      window.removeEventListener('keydown', blockEscape, true)
      if (window.history.state?.tallyBackRequiredName) {
        window.history.back()
      }
    }
  }, [])

  async function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cleanName = name.trim()
    if (!hasProfileName(cleanName)) {
      setError('Enter your name to continue.')
      return
    }

    setSaving(true)
    setError('')
    try {
      await onSave(cleanName)
    } catch (saveError) {
      console.error('[profile/name]', saveError)
      setError(saveError instanceof Error ? saveError.message : 'Could not save your name. Try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="required-name-backdrop">
      <section
        className="required-name-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="required-name-title"
        aria-describedby="required-name-description"
      >
        <div className="required-name-handle" aria-hidden="true" />

        <h2 id="required-name-title">What should we call you?</h2>
        <p id="required-name-description" className="required-name-description">
          This name appears on dues you share with other people.
        </p>

        <form onSubmit={submitName} className="required-name-form">
          <label htmlFor="required-profile-name">Your name</label>
          <input
            id="required-profile-name"
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              if (error) setError('')
            }}
            placeholder="Aakash"
            autoComplete="name"
            enterKeyHint="done"
            maxLength={60}
            disabled={saving}
            required
          />
          {error && <p className="required-name-error" role="alert">{error}</p>}
          <button type="submit" disabled={saving || !hasProfileName(name)}>
            {saving ? 'Saving…' : 'Save name'}
          </button>
        </form>
      </section>
    </div>
  )
}

function AddPersonModal({
  onClose,
  onSave,
  onImport,
  contactPickerAvailable,
}: {
  onClose: () => void
  onSave: (person: Person) => Promise<void>
  onImport: () => Promise<void>
  contactPickerAvailable: boolean
}) {
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const sheetRef = useRef<HTMLElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const dragStartRef = useRef({ y: 0, time: 0 })
  const dragYRef = useRef(0)
  const workingRef = useRef(false)
  const closingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)

  workingRef.current = working

  function closeSheet(force = false) {
    if (closingRef.current || (workingRef.current && !force)) return
    closingRef.current = true
    setClosing(true)
    setDragging(false)
    closeTimerRef.current = window.setTimeout(onClose, 160)
  }

  useBrowserBackDismiss(() => closeSheet())
  useEscapeDismiss(() => closeSheet(), working)

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || closingRef.current || workingRef.current) return
    dragStartRef.current = { y: event.clientY, time: performance.now() }
    dragYRef.current = 0
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    const nextDragY = Math.max(0, event.clientY - dragStartRef.current.y)
    dragYRef.current = nextDragY
    sheetRef.current?.style.setProperty('--sheet-drag-y', `${nextDragY}px`)
  }

  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const elapsed = Math.max(performance.now() - dragStartRef.current.time, 1)
    const velocity = dragYRef.current / elapsed
    if (dragYRef.current > Math.min(130, window.innerHeight * 0.16) || (dragYRef.current > 28 && velocity > 0.55)) {
      closeSheet()
      return
    }
    dragYRef.current = 0
    setDragging(false)
    sheetRef.current?.style.setProperty('--sheet-drag-y', '0px')
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sheetRef.current?.focus()

    return () => {
      document.body.style.overflow = previousOverflow
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const mobile = parseIndianMobileNumber(phone)
    if (!name.trim() || !mobile) {
      setError('Add contact name and valid 10-digit mobile number.')
      return
    }

    try {
      setWorking(true)
      setError('')
      await onSave({ name: name.trim(), phone: toE164(mobile) })
      closeSheet(true)
    } catch (saveError) {
      setError((saveError as Error).message || 'Could not save this person. Check connection and try again.')
    } finally {
      setWorking(false)
    }
  }

  async function importContacts() {
    try {
      setWorking(true)
      setError('')
      await onImport()
    } catch (importError) {
      if ((importError as Error).name !== 'AbortError') {
        setError((importError as Error).message || 'Could not open device contacts.')
      }
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className={`modal-backdrop add-person-backdrop ${closing ? 'closing' : ''}`} role="presentation" onPointerDown={(event) => { if (event.target === event.currentTarget) closeSheet() }}>
      <section
        ref={sheetRef}
        className={`modal-card add-person-modal ${dragging ? 'dragging' : ''} ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Add person"
        tabIndex={-1}
        style={{ '--sheet-drag-y': '0px' } as CSSProperties}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          className="add-person-grabber"
          type="button"
          aria-label="Drag down to close add person"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        ><span /></button>

        {contactPickerAvailable ? (
          <button className="contact-import-card" type="button" onClick={importContacts} disabled={working}>
            <span><Contact size={20} /></span>
            <span><strong>Choose from contacts</strong><small>Select one or more people from your phone</small></span>
            <ChevronRight size={18} />
          </button>
        ) : null}

        {contactPickerAvailable ? <div className="modal-separator"><span>or enter manually</span></div> : null}

        <form onSubmit={submit}>
          <div className="person-form-grid">
            <label>
              Contact name
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Aakash" autoComplete="name" maxLength={120} autoFocus={!contactPickerAvailable} />
            </label>
            <label>
              Mobile number
              <div className="phone-input compact">
                <span>+91</span>
                <input value={phone} onChange={(event) => setPhone(event.target.value.slice(0, 26))} placeholder="98765 43210" type="tel" inputMode="tel" autoComplete="tel-national" />
              </div>
            </label>
          </div>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button className="secondary-button" type="button" onClick={() => closeSheet()} disabled={working}>Cancel</button>
            <button className="primary-button" type="submit" disabled={working}>{working ? 'Saving…' : 'Save person'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

function AddEntryModal({
  currentUser,
  contact,
  entry,
  onClose,
  onSave,
}: {
  currentUser: Person
  contact: Person
  entry?: LedgerEntry
  onClose: () => void
  onSave: (entry: LedgerEntry) => Promise<void>
}) {
  const [amount, setAmount] = useState(entry ? String(entryOriginalAmount(entry)) : '')
  const [occasion, setOccasion] = useState(entry?.occasion ?? '')
  const [method, setMethod] = useState<PaymentMethod>(entry?.method ?? 'UPI')
  const [date, setDate] = useState(entry?.date ?? today())
  const [error, setError] = useState('')
  const [screenshots, setScreenshots] = useState<Array<{
    id: string
    file: File
    previewUrl: string
  }>>([])
  const [existingScreenshots, setExistingScreenshots] = useState<PaymentScreenshot[]>(entry?.screenshots ?? [])
  const [removedScreenshots, setRemovedScreenshots] = useState<PaymentScreenshot[]>([])
  const [saving, setSaving] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ completed: number; total: number } | null>(null)
  const screenshotInput = useRef<HTMLInputElement | null>(null)
  const previewUrls = useRef(new Set<string>())
  const sheetRef = useRef<HTMLElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const dragStartRef = useRef({ y: 0, time: 0 })
  const dragYRef = useRef(0)
  const draggingRef = useRef(false)
  const savingRef = useRef(false)
  const closingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)

  savingRef.current = saving

  function closeSheet(force = false) {
    if (closingRef.current || (savingRef.current && !force)) return
    closingRef.current = true
    draggingRef.current = false
    setClosing(true)
    setDragging(false)
    closeTimerRef.current = window.setTimeout(onClose, 160)
  }

  useBrowserBackDismiss(() => closeSheet())
  useEscapeDismiss(() => closeSheet(), saving)

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || closingRef.current || savingRef.current) return
    dragStartRef.current = { y: event.clientY, time: performance.now() }
    dragYRef.current = 0
    draggingRef.current = true
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(clientY: number) {
    if (!draggingRef.current || closingRef.current) return
    const nextDragY = Math.max(0, clientY - dragStartRef.current.y)
    dragYRef.current = nextDragY
    sheetRef.current?.style.setProperty('--sheet-drag-y', `${nextDragY}px`)
  }

  function finishDrag() {
    if (!draggingRef.current || closingRef.current) return
    draggingRef.current = false
    const elapsed = Math.max(performance.now() - dragStartRef.current.time, 1)
    const velocity = dragYRef.current / elapsed
    if (dragYRef.current > Math.min(130, window.innerHeight * 0.16) || (dragYRef.current > 28 && velocity > 0.55)) {
      closeSheet()
      return
    }
    dragYRef.current = 0
    setDragging(false)
    sheetRef.current?.style.setProperty('--sheet-drag-y', '0px')
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const moveSheet = (event: PointerEvent) => moveDrag(event.clientY)
    const finishSheetDrag = () => finishDrag()
    window.addEventListener('pointermove', moveSheet)
    window.addEventListener('pointerup', finishSheetDrag)
    window.addEventListener('pointercancel', finishSheetDrag)

    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('pointermove', moveSheet)
      window.removeEventListener('pointerup', finishSheetDrag)
      window.removeEventListener('pointercancel', finishSheetDrag)
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
      previewUrls.current.forEach((url) => URL.revokeObjectURL(url))
      previewUrls.current.clear()
    }
  }, [])

  function addScreenshots(event: ChangeEvent<HTMLInputElement>) {
    const incoming = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (!incoming.length) return

    const remainingSlots = MAX_PAYMENT_SCREENSHOTS - existingScreenshots.length - screenshots.length
    const existingFiles = new Set(
      screenshots.map(({ file }) => `${file.name}:${file.size}:${file.lastModified}`),
    )
    const accepted: File[] = []
    let validationError = ''

    for (const file of incoming) {
      const fileKey = `${file.name}:${file.size}:${file.lastModified}`
      if (!acceptedScreenshotTypes.includes(file.type)) {
        validationError = 'Use PNG, JPG, or WebP images.'
        continue
      }
      if (file.size > MAX_SCREENSHOT_SIZE) {
        validationError = 'Each screenshot must be smaller than 6 MB.'
        continue
      }
      if (existingFiles.has(fileKey)) continue
      existingFiles.add(fileKey)
      accepted.push(file)
    }

    if (accepted.length > remainingSlots) {
      validationError = 'Attach only one screenshot.'
    }

    const nextScreenshots = accepted.slice(0, Math.max(remainingSlots, 0)).map((file) => {
      const previewUrl = URL.createObjectURL(file)
      previewUrls.current.add(previewUrl)
      return {
        id: `${file.name}-${file.size}-${file.lastModified}`,
        file,
        previewUrl,
      }
    })

    if (nextScreenshots.length) {
      setScreenshots((current) => [...current, ...nextScreenshots])
    }
    setError(validationError)
  }

  function removeScreenshot(id: string) {
    setScreenshots((current) => current.filter((screenshot) => {
      if (screenshot.id !== id) return true
      URL.revokeObjectURL(screenshot.previewUrl)
      previewUrls.current.delete(screenshot.previewUrl)
      return false
    }))
    setError('')
  }

  function removeExistingScreenshot(path: string) {
    const screenshot = existingScreenshots.find((item) => item.path === path)
    if (!screenshot) return
    setExistingScreenshots((current) => current.filter((item) => item.path !== path))
    setRemovedScreenshots((current) => current.some((item) => item.path === path)
      ? current
      : [...current, screenshot])
    setError('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const numericAmount = Number(amount)
    if (!numericAmount || numericAmount <= 0 || !occasion.trim()) {
      setError('Add the amount and what it was for.')
      return
    }
    if (!hasValidMoneyPrecision(numericAmount)) {
      setError('Enter an amount with no more than two decimal places.')
      return
    }

    if (!existingScreenshots.length && !screenshots.length) {
      setError('Add one receiver screenshot.')
      return
    }

    if (!auth?.currentUser) {
      setError('Sign in again before saving this entry.')
      return
    }

    const entryId = entry?.id ?? `loan-${Date.now()}`
    let uploadedScreenshots: PaymentScreenshot[] = []
    let saveStage: 'upload' | 'ledger' = 'upload'

    try {
      setSaving(true)
      setError('')
      // Refresh once before Storage so newly-created phone sessions carry the
      // latest claims and are not rejected by a stale cached ID token.
      const authenticatedPhone = await getAuthenticatedPhone(auth.currentUser, true)
      if (!authenticatedPhone || authenticatedPhone !== toE164(currentUser.phone)) {
        const identityError = new Error('Authenticated phone does not match the active ledger.') as Error & { code: string }
        identityError.code = 'auth/identity-mismatch'
        throw identityError
      }
      if (screenshots.length) {
        setUploadProgress({ completed: 0, total: screenshots.length })
        uploadedScreenshots = await uploadPaymentScreenshots(
          entryId,
          auth.currentUser.uid,
          screenshots.map(({ file }) => file),
          (completed, total) => setUploadProgress({ completed, total }),
        )
      }

      saveStage = 'ledger'
      await onSave({
        id: entryId,
        lender: entry?.lender ?? currentUser,
        borrower: entry?.borrower ?? contact,
        amount: numericAmount,
        occasion: occasion.trim(),
        method,
        date,
        status: entry?.status ?? 'open',
        ...(typeof entry?.originalAmount === 'number' ? { originalAmount: entry.originalAmount } : {}),
        ...(typeof entry?.paidAmount === 'number' ? { paidAmount: entry.paidAmount } : {}),
        ...(typeof entry?.remainingAmount === 'number' ? { remainingAmount: entry.remainingAmount } : {}),
        ...(entry?.lastRepaymentId ? { lastRepaymentId: entry.lastRepaymentId } : {}),
        ...(entry?.createdBy ? { createdBy: entry.createdBy } : {}),
        ...(entry?.review ? { review: entry.review } : {}),
        ...(existingScreenshots.length || uploadedScreenshots.length
          ? { screenshots: [...existingScreenshots, ...uploadedScreenshots] }
          : {}),
      })
      if (removedScreenshots.length) {
        try {
          await deletePaymentScreenshots(removedScreenshots)
        } catch (deleteError) {
          console.warn('[TallyBack] Removed screenshot cleanup failed', deleteError)
        }
      }
    } catch (saveError) {
      if (uploadedScreenshots.length) await deletePaymentScreenshots(uploadedScreenshots)
      const details = firebaseErrorDetails(saveError)
      console.error('[TallyBack] Due save failed', {
        stage: saveStage,
        code: details.code,
        message: details.message,
        entryId,
        uid: auth.currentUser.uid,
      })
      setError(details.code === 'auth/identity-mismatch'
        ? 'Signed-in number changed. Close this sheet and try again.'
        : saveStage === 'upload'
          ? 'Could not upload the payment screenshot. Refresh once and try again.'
          : `Could not ${entry ? 'update' : 'save'} this due. Refresh once and try again.`)
    } finally {
      setSaving(false)
      setUploadProgress(null)
    }
  }

  const saveLabel = saving
    ? uploadProgress
      ? `Uploading ${uploadProgress.completed}/${uploadProgress.total}`
      : 'Saving…'
    : entry ? 'Save changes' : 'Save entry'

  return (
    <div
      className={`modal-backdrop add-entry-backdrop ${closing ? 'closing' : ''}`}
      role="presentation"
      onPointerDown={(event) => { if (event.target === event.currentTarget) closeSheet() }}
    >
      <section
        ref={sheetRef}
        className={`modal-card add-entry-modal ${dragging ? 'dragging' : ''} ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-entry-title"
        style={{ '--sheet-drag-y': '0px' } as CSSProperties}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          className="add-entry-grabber"
          type="button"
          aria-label="Drag down to close add due"
          onPointerDown={startDrag}
        ><span /></button>
        <div className="modal-header add-entry-header">
          <div>
            <h2 id="add-entry-title">{entry ? 'Edit due' : 'Add due'}</h2>
          </div>
          <button className="icon-button" type="button" onClick={() => closeSheet()} aria-label="Close dialog" disabled={saving}>
            <X size={20} />
          </button>
        </div>

        <form className="add-entry-form" onSubmit={submit}>
          <div className="add-entry-body">
            <div className="form-grid entry-form-grid">
              <label className="amount-field">
                Amount
                <div className="money-input">
                  <span>₹</span>
                  <input
                    value={amount}
                    onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
                    placeholder="0"
                    inputMode="decimal"
                    autoFocus
                  />
                </div>
              </label>
              <label className="entry-occasion-field">
                What was it for?
                <input value={occasion} onChange={(event) => setOccasion(event.target.value)} placeholder="Dinner, tickets, rent…" />
              </label>
              <label className="entry-method-field">
                Paid using
                <MethodPicker value={method} onChange={setMethod} />
              </label>
              <div className="entry-date-field form-field">
                <span>Date</span>
                <DatePicker value={date} onChange={setDate} />
              </div>
            </div>

            <section className="payment-upload" aria-labelledby="payment-upload-title">
              <div className="payment-upload-heading">
                <div>
                  <strong id="payment-upload-title">Amount sent &amp; receiver screenshot</strong>
                  <span>Required · 1 screenshot · 6 MB maximum</span>
                </div>
                <button
                  className="payment-upload-button"
                  type="button"
                  onClick={() => screenshotInput.current?.click()}
                  disabled={saving || existingScreenshots.length + screenshots.length >= MAX_PAYMENT_SCREENSHOTS}
                >
                  <ImagePlus size={16} /> Add images
                </button>
                <input
                  ref={screenshotInput}
                  className="visually-hidden"
                  type="file"
                  accept={acceptedScreenshotTypes.join(',')}
                  onChange={addScreenshots}
                  aria-label="Upload receiver screenshots"
                />
              </div>

              {existingScreenshots.length ? (
                <PaymentScreenshotGallery
                  screenshots={existingScreenshots}
                  label="Receiver screenshot"
                  onRemove={removeExistingScreenshot}
                  removingDisabled={saving}
                />
              ) : null}

              {screenshots.length ? (
                <div className="payment-preview-rail" aria-label="Selected receiver screenshots">
                  {screenshots.map((screenshot, index) => (
                    <figure className="payment-preview-card" key={screenshot.id}>
                      <img src={screenshot.previewUrl} alt={`Receiver screenshot ${index + 1}`} />
                      <button
                        type="button"
                        onClick={() => removeScreenshot(screenshot.id)}
                        aria-label={`Remove ${screenshot.file.name}`}
                        disabled={saving}
                      >
                        <Trash2 size={13} />
                      </button>
                    </figure>
                  ))}
                </div>
              ) : null}
            </section>

            {error && <p className="form-error">{error}</p>}
          </div>
          <div className="modal-actions add-entry-actions">
            <button className="secondary-button" type="button" onClick={() => closeSheet()} disabled={saving}>Cancel</button>
            <button className="primary-button" type="submit" disabled={saving}>
              {saving ? <LoaderCircle className="spin" size={16} /> : null}
              {saveLabel}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

function PaymentScreenshotGallery({
  screenshots,
  label,
  onRemove,
  removingDisabled = false,
  compact = false,
}: {
  screenshots: PaymentScreenshot[]
  label: string
  onRemove?: (path: string) => void
  removingDisabled?: boolean
  compact?: boolean
}) {
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({})
  const [failedPaths, setFailedPaths] = useState<string[]>([])
  const [activeScreenshot, setActiveScreenshot] = useState<{ url: string; name: string } | null>(null)
  const lightboxHistoryPushed = useRef(false)

  function closeActiveScreenshot() {
    if (lightboxHistoryPushed.current && window.history.state?.tallyBackScreenshot) {
      window.history.back()
      return
    }
    lightboxHistoryPushed.current = false
    setActiveScreenshot(null)
  }

  useEffect(() => {
    let cancelled = false
    const createdUrls: string[] = []

    screenshots.forEach((screenshot) => {
      loadPaymentScreenshot(screenshot).then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url)
          return
        }
        createdUrls.push(url)
        setImageUrls((current) => ({ ...current, [screenshot.path]: url }))
      }).catch(() => {
        if (!cancelled) setFailedPaths((current) => [...current, screenshot.path])
      })
    })

    return () => {
      cancelled = true
      createdUrls.forEach((url) => URL.revokeObjectURL(url))
    }
  }, [screenshots])

  useEffect(() => {
    if (!activeScreenshot) return
    window.history.pushState({ ...window.history.state, tallyBackScreenshot: true }, '', window.location.href)
    lightboxHistoryPushed.current = true

    function closeOnHistoryBack() {
      lightboxHistoryPushed.current = false
      setActiveScreenshot(null)
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      closeActiveScreenshot()
    }
    window.addEventListener('popstate', closeOnHistoryBack)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('popstate', closeOnHistoryBack)
      window.removeEventListener('keydown', closeOnEscape, true)
      if (lightboxHistoryPushed.current && window.history.state?.tallyBackScreenshot) {
        lightboxHistoryPushed.current = false
        window.history.back()
      }
    }
  }, [activeScreenshot])

  return (
    <div className={`ledger-proof-block ${compact ? 'ledger-proof-compact' : ''}`}>
      <div className="ledger-proof-heading">
        <span><ImageIcon size={13} /> {label}</span>
        <small>{screenshots.length} {screenshots.length === 1 ? 'image' : 'images'}</small>
      </div>
      <div className="ledger-proof-rail">
        {screenshots.map((screenshot, index) => {
          const imageUrl = imageUrls[screenshot.path]
          const failed = failedPaths.includes(screenshot.path)
          return (
            <div className="ledger-proof-item" key={screenshot.path}>
              <button
                type="button"
                className="ledger-proof-image"
                onClick={() => imageUrl && setActiveScreenshot({ url: imageUrl, name: screenshot.name })}
                disabled={!imageUrl}
                aria-label={`View ${label.toLowerCase()} ${index + 1}`}
              >
                {imageUrl ? (
                  <img src={imageUrl} alt="" />
                ) : failed ? (
                  <span><ImageIcon size={18} /> Unavailable</span>
                ) : (
                  <span><LoaderCircle className="spin" size={18} /> Loading</span>
                )}
              </button>
              {onRemove ? (
                <button
                  type="button"
                  className="ledger-proof-remove"
                  onClick={() => onRemove(screenshot.path)}
                  disabled={removingDisabled}
                  aria-label={`Remove ${screenshot.name || `${label.toLowerCase()} ${index + 1}`}`}
                >
                  <Trash2 size={13} />
                </button>
              ) : null}
            </div>
          )
        })}
      </div>

      {activeScreenshot ? createPortal(
        <div className="screenshot-lightbox" role="presentation" onPointerDown={closeActiveScreenshot}>
          <section role="dialog" aria-modal="true" aria-label={label} onPointerDown={(event) => event.stopPropagation()}>
            <img src={activeScreenshot.url} alt={activeScreenshot.name} />
          </section>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}

export function RepaymentModal({
  entry,
  mode,
  payeeUpiId,
  onClose,
  onSend,
}: {
  entry: LedgerEntry
  mode: 'request' | 'record'
  payeeUpiId?: string | null
  onClose: () => void
  onSend: (draft: RepaymentSubmissionDraft) => Promise<void>
}) {
  const remainingDue = entryRemainingAmount(entry)
  const screenshotLabel = mode === 'record' ? 'Receiver screenshot' : 'Payer screenshot'
  const [amount, setAmount] = useState(String(remainingDue))
  const [date, setDate] = useState(today())
  const [method, setMethod] = useState<PaymentMethod>('UPI')
  const [note, setNote] = useState('')
  const [proofFiles, setProofFiles] = useState<Array<{ id: string; file: File; previewUrl: string }>>([])
  const [activePreview, setActivePreview] = useState<{ url: string; name: string } | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)
  const proofInputRef = useRef<HTMLInputElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const previewUrlsRef = useRef(new Set<string>())
  const previewHistoryPushed = useRef(false)
  const dragStartRef = useRef({ y: 0, time: 0 })
  const dragYRef = useRef(0)
  const workingRef = useRef(false)
  const closingRef = useRef(false)

  workingRef.current = working

  function closeSheet() {
    if (closingRef.current || workingRef.current) return
    closingRef.current = true
    setClosing(true)
    setDragging(false)
    closeTimerRef.current = window.setTimeout(onClose, 160)
  }

  useBrowserBackDismiss(() => closeSheet())
  useEscapeDismiss(() => closeSheet(), working)

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || closingRef.current || workingRef.current) return
    dragStartRef.current = { y: event.clientY, time: performance.now() }
    dragYRef.current = 0
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    const nextY = Math.max(0, event.clientY - dragStartRef.current.y)
    dragYRef.current = nextY
    sheetRef.current?.style.setProperty('--sheet-drag-y', `${nextY}px`)
  }

  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const elapsed = Math.max(performance.now() - dragStartRef.current.time, 1)
    const velocity = dragYRef.current / elapsed
    if (dragYRef.current > Math.min(130, window.innerHeight * 0.16) || (dragYRef.current > 28 && velocity > 0.55)) {
      closeSheet()
      return
    }
    dragYRef.current = 0
    setDragging(false)
    sheetRef.current?.style.setProperty('--sheet-drag-y', '0px')
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
      previewUrlsRef.current.forEach((url) => URL.revokeObjectURL(url))
      previewUrlsRef.current.clear()
    }
  }, [])

  useEffect(() => {
    if (!activePreview) return
    window.history.pushState({ ...window.history.state, tallyBackScreenshot: true }, '', window.location.href)
    previewHistoryPushed.current = true
    const closeOnBack = () => {
      previewHistoryPushed.current = false
      setActivePreview(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      closePreview()
    }
    window.addEventListener('popstate', closeOnBack)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('popstate', closeOnBack)
      window.removeEventListener('keydown', closeOnEscape, true)
      if (previewHistoryPushed.current && window.history.state?.tallyBackScreenshot) {
        previewHistoryPushed.current = false
        window.history.back()
      }
    }
  }, [activePreview])

  function closePreview() {
    if (previewHistoryPushed.current && window.history.state?.tallyBackScreenshot) {
      window.history.back()
      return
    }
    previewHistoryPushed.current = false
    setActivePreview(null)
  }

  function addProofFiles(event: ChangeEvent<HTMLInputElement>) {
    const incoming = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (!incoming.length) return

    const existingKeys = new Set(proofFiles.map(({ file }) => `${file.name}:${file.size}:${file.lastModified}`))
    const accepted: File[] = []
    let validationError = ''
    incoming.forEach((file) => {
      const key = `${file.name}:${file.size}:${file.lastModified}`
      if (!acceptedScreenshotTypes.includes(file.type)) {
        validationError = 'Use PNG, JPG, or WebP screenshots.'
        return
      }
      if (file.size > MAX_SCREENSHOT_SIZE) {
        validationError = 'Each screenshot must be 6 MB or smaller.'
        return
      }
      if (existingKeys.has(key)) return
      existingKeys.add(key)
      accepted.push(file)
    })

    const available = MAX_PAYMENT_SCREENSHOTS - proofFiles.length
    if (accepted.length > available) validationError = 'Attach only one screenshot.'
    const next = accepted.slice(0, Math.max(0, available)).map((file) => {
      const previewUrl = URL.createObjectURL(file)
      previewUrlsRef.current.add(previewUrl)
      return { id: `${file.name}-${file.size}-${file.lastModified}`, file, previewUrl }
    })
    if (next.length) setProofFiles((current) => [...current, ...next])
    setError(validationError)
  }

  function removeProof(id: string) {
    setProofFiles((current) => current.filter((proof) => {
      if (proof.id !== id) return true
      URL.revokeObjectURL(proof.previewUrl)
      previewUrlsRef.current.delete(proof.previewUrl)
      return false
    }))
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const numericAmount = Number(amount)
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError('Enter payment amount greater than zero.')
      return
    }
    if (!hasValidMoneyPrecision(numericAmount)) {
      setError('Enter an amount with no more than two decimal places.')
      return
    }
    if (numericAmount > remainingDue) {
      setError(`Amount cannot exceed remaining due of ${money.format(remainingDue)}.`)
      return
    }
    if (!date) {
      setError('Choose payment date.')
      return
    }
    if (date > today()) {
      setError('Payment date cannot be in the future.')
      return
    }
    if (mode === 'request' && !proofFiles.length) {
      setError('Add at least one payer screenshot.')
      return
    }

    try {
      setWorking(true)
      setError('')
      await onSend({
        amount: numericAmount,
        method,
        paidAt: date,
        note,
        proofFiles: proofFiles.map(({ file }) => file),
      })
      onClose()
    } catch (sendError) {
      setError(actionableFirebaseError(
        sendError,
        mode === 'record'
          ? 'Payment could not be saved. Check connection and retry.'
          : 'Payment request could not be sent. Check connection and retry.',
      ))
    } finally {
      setWorking(false)
    }
  }

  return (
    <div
      className={`modal-backdrop repayment-backdrop ${closing ? 'closing' : ''}`}
      role="presentation"
      onPointerDown={(event) => { if (event.target === event.currentTarget) closeSheet() }}
    >
      <section
        ref={sheetRef}
        className={`modal-card repayment-modal ${dragging ? 'dragging' : ''} ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="repayment-title"
        style={{ '--sheet-drag-y': '0px' } as CSSProperties}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          className="add-entry-grabber"
          type="button"
          aria-label="Drag down to close record payment"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        ><span /></button>
        <div className="modal-header repayment-header">
          <div>
            {mode === 'request' ? <p className="modal-kicker">Offline repayment</p> : null}
            <h2 id="repayment-title">Record payment</h2>
          </div>
          <button className="icon-button" type="button" onClick={closeSheet} aria-label="Close dialog" disabled={working}>
            <X size={20} />
          </button>
        </div>

        <div className="repayment-summary">
          <div><span>{entry.occasion}</span><small>Remaining due</small></div>
          <strong>{money.format(remainingDue)}</strong>
        </div>

        {mode === 'request' ? (
          <UpiPayPanel
            upiId={payeeUpiId}
            payeeName={entry.lender.name}
            amount={Number(amount) <= remainingDue && hasValidMoneyPrecision(Number(amount)) ? Number(amount) : 0}
            note={`TallyBack ${entry.occasion}`}
          />
        ) : null}

        <form onSubmit={submit}>
          <div className="repayment-fields">
            <label>
              Amount paid
              <div className="money-input">
                <span>₹</span>
                <input
                  value={amount}
                  onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
                  inputMode="decimal"
                  placeholder="0"
                  disabled={working}
                />
              </div>
            </label>
            <label>
              Payment method
              <MethodPicker value={method} onChange={setMethod} disabled={working} options={repaymentMethodOptions[mode]} />
            </label>
            <label className="repayment-note">
              Note
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value.slice(0, 280))}
                rows={1}
                placeholder="Reference number or short note"
                disabled={working}
              />
            </label>
            <div className="form-field">
              <span>Payment date</span>
              <DatePicker value={date} onChange={setDate} max={today()} />
            </div>
          </div>

          <section className="repayment-proof" aria-labelledby="repayment-proof-title">
            <div className="repayment-proof-heading">
              <div>
                <strong id="repayment-proof-title">{screenshotLabel}</strong>
                <span>{mode === 'request' ? 'Required · 1 screenshot' : 'Optional · 1 screenshot maximum'} · 6 MB</span>
              </div>
              <button
                className="payment-upload-button"
                type="button"
                onClick={() => proofInputRef.current?.click()}
                disabled={working || proofFiles.length >= MAX_PAYMENT_SCREENSHOTS}
              >
                <ImagePlus size={16} /> Add screenshots
              </button>
              <input
                ref={proofInputRef}
                className="visually-hidden"
                type="file"
                accept={acceptedScreenshotTypes.join(',')}
                aria-label={`Upload ${screenshotLabel.toLowerCase()}`}
                onChange={addProofFiles}
              />
            </div>
            {proofFiles.length ? (
              <div className="repayment-preview-rail">
                {proofFiles.map((proof, index) => (
                  <figure key={proof.id} className="repayment-preview-card">
                    <button type="button" className="repayment-preview-open" onClick={() => setActivePreview({ url: proof.previewUrl, name: proof.file.name })}>
                      <img src={proof.previewUrl} alt={`${screenshotLabel} ${index + 1}`} />
                    </button>
                    <button type="button" className="repayment-preview-remove" onClick={() => removeProof(proof.id)} disabled={working}>
                      <Trash2 size={12} /> Remove
                    </button>
                  </figure>
                ))}
              </div>
            ) : null}
          </section>

          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <div className="modal-actions repayment-actions">
            <button className="secondary-button" type="button" onClick={closeSheet} disabled={working}>Cancel</button>
            <button className="primary-button" type="submit" disabled={working}>
              {working ? <LoaderCircle className="spin" size={16} /> : null}
              {working
                ? mode === 'record' ? 'Saving payment…' : 'Uploading & sending…'
                : mode === 'record' ? 'Save payment' : 'Send for approval'}
            </button>
          </div>
        </form>
      </section>

      {activePreview ? createPortal(
        <div className="screenshot-lightbox" role="presentation" onPointerDown={closePreview}>
          <section role="dialog" aria-modal="true" aria-label="Payment screenshot" onPointerDown={(event) => event.stopPropagation()}>
            <img src={activePreview.url} alt={activePreview.name} />
          </section>
        </div>,
        document.body,
      ) : null}
    </div>
  )
}

export type BulkPaymentSubmission = {
  totalAmount: number
  method: PaymentMethod
  paidAt: string
  proofFile: File | null
  allocations: Array<{ entry: LedgerEntry; amount: number; note: string }>
}

export function bulkPaymentNote(totalAmount: number, allocation: { amount: number; remaining: number }, userNote: string) {
  const parts = [`Part of ${money.format(totalAmount)} offline payment`]
  if (allocation.amount < allocation.remaining) {
    parts.unshift(`${money.format(allocation.amount)} already paid, ${money.format(allocation.remaining - allocation.amount)} left`)
  }
  if (userNote.trim()) parts.push(userNote.trim())
  return parts.join(' · ').slice(0, 280)
}

export function BulkPaymentModal({
  person,
  dues,
  onClose,
  onSave,
}: {
  person: Person
  dues: LedgerEntry[]
  onClose: () => void
  onSave: (submission: BulkPaymentSubmission) => Promise<void>
}) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(today())
  const [method, setMethod] = useState<PaymentMethod>('UPI')
  const [note, setNote] = useState('')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [proof, setProof] = useState<{ file: File; previewUrl: string } | null>(null)
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)
  const proofInputRef = useRef<HTMLInputElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const previewUrlRef = useRef<string | null>(null)
  const dragStartRef = useRef({ y: 0, time: 0 })
  const dragYRef = useRef(0)
  const workingRef = useRef(false)
  const closingRef = useRef(false)

  workingRef.current = working

  const numericAmount = Number(amount)
  const dueById = new Map(dues.map((entry) => [entry.id, entry]))
  const selectedDues = selectedIds.flatMap((id) => {
    const entry = dueById.get(id)
    return entry ? [{ id, remaining: entryRemainingAmount(entry) }] : []
  })
  const { allocations, unallocated } = allocateBulkPayment(numericAmount, selectedDues)
  const allocationById = new Map(allocations.map((allocation) => [allocation.id, allocation]))
  const amountEntered = Number.isFinite(numericAmount) && numericAmount > 0
  const selectionFull = amountEntered && unallocated <= 0

  function closeSheet() {
    if (closingRef.current || workingRef.current) return
    closingRef.current = true
    setClosing(true)
    setDragging(false)
    closeTimerRef.current = window.setTimeout(onClose, 160)
  }

  useBrowserBackDismiss(() => closeSheet())
  useEscapeDismiss(() => closeSheet(), working)

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || closingRef.current || workingRef.current) return
    dragStartRef.current = { y: event.clientY, time: performance.now() }
    dragYRef.current = 0
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    const nextY = Math.max(0, event.clientY - dragStartRef.current.y)
    dragYRef.current = nextY
    sheetRef.current?.style.setProperty('--sheet-drag-y', `${nextY}px`)
  }

  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closingRef.current) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const elapsed = Math.max(performance.now() - dragStartRef.current.time, 1)
    const velocity = dragYRef.current / elapsed
    if (dragYRef.current > Math.min(130, window.innerHeight * 0.16) || (dragYRef.current > 28 && velocity > 0.55)) {
      closeSheet()
      return
    }
    dragYRef.current = 0
    setDragging(false)
    sheetRef.current?.style.setProperty('--sheet-drag-y', '0px')
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previousOverflow
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  function toggleDue(id: string) {
    setError('')
    setSelectedIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id)
      if (selectionFull || !amountEntered) return current
      return [...current, id]
    })
  }

  function chooseProof(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    if (!acceptedScreenshotTypes.includes(file.type)) {
      setError('Use PNG, JPG, or WebP screenshots.')
      return
    }
    if (file.size > MAX_SCREENSHOT_SIZE) {
      setError('Each screenshot must be 6 MB or smaller.')
      return
    }
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    const previewUrl = URL.createObjectURL(file)
    previewUrlRef.current = previewUrl
    setProof({ file, previewUrl })
    setError('')
  }

  function removeProof() {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    previewUrlRef.current = null
    setProof(null)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!amountEntered) {
      setError('Enter payment amount greater than zero.')
      return
    }
    if (!hasValidMoneyPrecision(numericAmount)) {
      setError('Enter an amount with no more than two decimal places.')
      return
    }
    if (!allocations.length) {
      setError('Select the dues this payment covers.')
      return
    }
    if (allocations.length < selectedDues.length) {
      setError('Some selected dues are not covered by this amount. Unselect them.')
      return
    }
    if (unallocated > 0) {
      setError(`${money.format(unallocated)} is not assigned yet. Select more dues or lower the amount.`)
      return
    }
    if (!date || date > today()) {
      setError('Choose a payment date that is not in the future.')
      return
    }

    try {
      setWorking(true)
      setError('')
      await onSave({
        totalAmount: numericAmount,
        method,
        paidAt: date,
        proofFile: proof?.file ?? null,
        allocations: allocations.map((allocation) => ({
          entry: dueById.get(allocation.id)!,
          amount: allocation.amount,
          note: bulkPaymentNote(numericAmount, allocation, note),
        })),
      })
      onClose()
    } catch (saveError) {
      setError(actionableFirebaseError(saveError, 'Payment could not be saved. Check connection and retry.'))
    } finally {
      setWorking(false)
    }
  }

  const firstName = person.name.split(' ')[0]

  return (
    <div
      className={`modal-backdrop repayment-backdrop ${closing ? 'closing' : ''}`}
      role="presentation"
      onPointerDown={(event) => { if (event.target === event.currentTarget) closeSheet() }}
    >
      <section
        ref={sheetRef}
        className={`modal-card repayment-modal bulk-payment-modal ${dragging ? 'dragging' : ''} ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-payment-title"
        style={{ '--sheet-drag-y': '0px' } as CSSProperties}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          className="add-entry-grabber"
          type="button"
          aria-label="Drag down to close record payment"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        ><span /></button>
        <div className="modal-header repayment-header">
          <div>
            <p className="modal-kicker">Offline payment from {firstName}</p>
            <h2 id="bulk-payment-title">Record payment</h2>
          </div>
          <button className="icon-button" type="button" onClick={closeSheet} aria-label="Close dialog" disabled={working}>
            <X size={20} />
          </button>
        </div>

        <form onSubmit={submit}>
          <div className="repayment-fields">
            <label>
              Amount received
              <div className="money-input">
                <span>₹</span>
                <input
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value.replace(/[^0-9.]/g, ''))
                    setError('')
                  }}
                  inputMode="decimal"
                  placeholder="0"
                  disabled={working}
                  autoFocus
                />
              </div>
            </label>
            <label>
              Payment method
              <MethodPicker value={method} onChange={setMethod} disabled={working} options={repaymentMethodOptions.record} />
            </label>
            <label className="repayment-note">
              Note
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value.slice(0, 160))}
                rows={1}
                placeholder="Reference number or short note"
                disabled={working}
              />
            </label>
            <div className="form-field">
              <span>Payment date</span>
              <DatePicker value={date} onChange={setDate} max={today()} />
            </div>
          </div>

          <section className="bulk-due-picker" aria-labelledby="bulk-due-title">
            <div className="bulk-due-heading">
              <strong id="bulk-due-title">Dues this payment covers</strong>
              <span>
                {!amountEntered
                  ? 'Enter the amount first'
                  : unallocated > 0
                    ? `${money.format(unallocated)} left to assign`
                    : 'Amount fully assigned'}
              </span>
            </div>
            <div className="bulk-due-list">
              {dues.map((entry) => {
                const selected = selectedIds.includes(entry.id)
                const allocation = allocationById.get(entry.id)
                const remaining = entryRemainingAmount(entry)
                const disabled = working || (!selected && (selectionFull || !amountEntered))
                return (
                  <label key={entry.id} className={`bulk-due-option ${selected ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}>
                    <input type="checkbox" checked={selected} disabled={disabled} onChange={() => toggleDue(entry.id)} />
                    <span className="bulk-due-copy">
                      <strong>{entry.occasion}</strong>
                      <small>{entry.method} · {shortDate.format(new Date(`${entry.date}T00:00:00`))}</small>
                    </span>
                    <span className="bulk-due-amount">
                      <strong>{money.format(remaining)}</strong>
                      {selected ? (
                        <small className={allocation?.clears ? 'clears' : 'partial'}>
                          {!allocation
                            ? 'Not covered'
                            : allocation.clears
                              ? 'Marked paid'
                              : `${money.format(allocation.amount)} paid · ${money.format(remaining - allocation.amount)} left`}
                        </small>
                      ) : null}
                    </span>
                  </label>
                )
              })}
            </div>
          </section>

          <section className="repayment-proof" aria-labelledby="bulk-proof-title">
            <div className="repayment-proof-heading">
              <div>
                <strong id="bulk-proof-title">Receiver screenshot</strong>
                <span>Optional · attached to every selected due · 6 MB</span>
              </div>
              <button
                className="payment-upload-button"
                type="button"
                onClick={() => proofInputRef.current?.click()}
                disabled={working || Boolean(proof)}
              >
                <ImagePlus size={16} /> Add screenshot
              </button>
              <input
                ref={proofInputRef}
                className="visually-hidden"
                type="file"
                accept={acceptedScreenshotTypes.join(',')}
                aria-label="Upload receiver screenshot"
                onChange={chooseProof}
              />
            </div>
            {proof ? (
              <div className="repayment-preview-rail">
                <figure className="repayment-preview-card">
                  <span className="repayment-preview-open"><img src={proof.previewUrl} alt="Receiver screenshot" /></span>
                  <button type="button" className="repayment-preview-remove" onClick={removeProof} disabled={working}>
                    <Trash2 size={12} /> Remove
                  </button>
                </figure>
              </div>
            ) : null}
          </section>

          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <div className="modal-actions repayment-actions">
            <button className="secondary-button" type="button" onClick={closeSheet} disabled={working}>Cancel</button>
            <button className="primary-button" type="submit" disabled={working}>
              {working ? <LoaderCircle className="spin" size={16} /> : null}
              {working ? 'Saving payment…' : allocations.length > 1 ? `Save across ${allocations.length} dues` : 'Save payment'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

function ReviewRequestModal({
  entry,
  onClose,
  onSend,
}: {
  entry: LedgerEntry
  onClose: () => void
  onSend: (draft: ReviewSubmissionDraft) => Promise<void>
}) {
  const [amount, setAmount] = useState(String(entryOriginalAmount(entry)))
  const [method, setMethod] = useState<PaymentMethod>(entry.method)
  const [occasion, setOccasion] = useState(entry.occasion)
  const [date, setDate] = useState(entry.date)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)

  useBrowserBackDismiss(() => {
    if (!working) onClose()
  })
  useEscapeDismiss(onClose, working)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const proposedAmount = Number(amount)
    if (!Number.isFinite(proposedAmount) || proposedAmount <= 0) {
      setError('Enter the amount you believe is correct.')
      return
    }
    if (!hasValidMoneyPrecision(proposedAmount)) {
      setError('Enter an amount with no more than two decimal places.')
      return
    }
    if (proposedAmount < entryPaidAmount(entry)) {
      setError(`Amount cannot be less than ${money.format(entryPaidAmount(entry))} already approved.`)
      return
    }
    if (!occasion.trim()) {
      setError('Enter what the payment was for.')
      return
    }
    if (!date) {
      setError('Choose the correct date.')
      return
    }
    if (
      proposedAmount === entryOriginalAmount(entry)
      && method === entry.method
      && occasion.trim() === entry.occasion
      && date === entry.date
    ) {
      setError('Change at least one detail before sending for review.')
      return
    }

    try {
      setWorking(true)
      setError('')
      await onSend({
        kind: 'amount',
        proposedAmount,
        proposedMethod: method,
        proposedOccasion: occasion.trim(),
        proposedDate: date,
        note,
        proofFiles: [],
      })
      onClose()
    } catch {
      setError('Could not send this review request. Please try again.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!working) onClose() }}>
      <section
        className="modal-card review-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="review-request-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>

            <h2 id="review-request-title">What needs reviewing?</h2>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close dialog" disabled={working}>
            <X size={20} />
          </button>
        </div>

        <div className="review-entry-block">
          <p className="review-section-label">Due being reviewed</p>
          <div className="review-entry-context">
            <div>
              <span>{entry.occasion}</span>
              <small>Recorded by {entry.lender.name}</small>
            </div>
            <strong>{money.format(entryRemainingAmount(entry))}</strong>
          </div>
        </div>

        <form onSubmit={submit}>
          <div className="review-response-section">
            <div className="review-step-heading">
              <span>1</span>
              <div>
                <strong>Add correct details</strong>
                <small>Only changed details will be sent for review.</small>
              </div>
            </div>

            <div className="review-details-grid">
              <label className="review-detail-field">
                Amount
                <div className="money-input">
                  <span>₹</span>
                  <input
                    value={amount}
                    onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ''))}
                    inputMode="decimal"
                  />
                </div>
              </label>
              <label className="review-detail-field">
                Paid using
                <MethodPicker value={method} onChange={setMethod} />
              </label>
              <label className="review-detail-field">
                What was it for?
                <input value={occasion} onChange={(event) => setOccasion(event.target.value)} />
              </label>
              <div className="review-detail-field form-field">
                <span>Date</span>
                <DatePicker value={date} onChange={setDate} />
              </div>
            </div>

            <label className="review-field">
              Note <span>(optional)</span>
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value.slice(0, 280))}
                placeholder="Explain what looks wrong…"
                rows={3}
              />
            </label>
          </div>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={working}>Cancel</button>
            <button className="primary-button" type="submit" disabled={working}>{working ? 'Sending…' : 'Send for review'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

export function UpiIdModal({
  currentUpiId,
  onClose,
  onSave,
}: {
  currentUpiId: string | null
  onClose: () => void
  onSave: (upiId: string | null) => Promise<void>
}) {
  const [value, setValue] = useState(currentUpiId ?? '')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useBrowserBackDismiss(() => {
    if (!working) onClose()
  })
  useEscapeDismiss(onClose, working)

  async function save(upiId: string | null) {
    try {
      setWorking(true)
      setError('')
      await onSave(upiId)
      onClose()
    } catch (saveError) {
      setError(actionableFirebaseError(saveError, 'UPI ID could not be saved. Check connection and retry.'))
    } finally {
      setWorking(false)
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    const upiId = normalizeUpiId(value)
    if (!isValidUpiId(upiId)) {
      setError('Enter a UPI ID like name@okhdfcbank.')
      return
    }
    void save(upiId)
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!working) onClose() }}>
      <section className="modal-card upi-id-modal" role="dialog" aria-modal="true" aria-labelledby="upi-id-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2 id="upi-id-title">Your UPI ID</h2>
            <p>Friends who owe you can pay it straight from any UPI app. No fees.</p>
          </div>
          <button className="icon-button" type="button" onClick={onClose} aria-label="Close dialog" disabled={working}>
            <X size={20} />
          </button>
        </div>
        <form onSubmit={submit}>
          <div className="upi-id-field">
            <label htmlFor="upi-id-input">UPI ID</label>
            <span className={`upi-id-input${isValidUpiId(normalizeUpiId(value)) ? ' valid' : ''}`}>
              <span className="upi-id-input-icon" aria-hidden="true"><Smartphone size={16} /></span>
              <input
                id="upi-id-input"
                aria-describedby="upi-id-hint"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                placeholder="name@okhdfcbank"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                inputMode="email"
                maxLength={100}
                disabled={working}
              />
              {isValidUpiId(normalizeUpiId(value)) ? <CheckCircle2 className="upi-id-input-check" size={17} aria-hidden="true" /> : null}
            </span>
            <small id="upi-id-hint">Find it in your UPI app's profile, like name@okhdfcbank or 9876543210@ybl.</small>
          </div>
          {error ? <p className="form-error" role="alert">{error}</p> : null}
          <div className="modal-actions">
            {currentUpiId
              ? <button className="secondary-button" type="button" onClick={() => void save(null)} disabled={working}>Remove</button>
              : <button className="secondary-button" type="button" onClick={onClose} disabled={working}>Cancel</button>}
            <button className="primary-button" type="submit" disabled={working}>{working ? 'Saving…' : 'Save UPI ID'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

function DeleteDueModal({
  entry,
  onClose,
  onDelete,
}: {
  entry: LedgerEntry
  onClose: () => void
  onDelete: (entry: LedgerEntry) => Promise<void>
}) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useBrowserBackDismiss(() => {
    if (!working) onClose()
  })
  useEscapeDismiss(onClose, working)

  async function submit(event: FormEvent) {
    event.preventDefault()
    try {
      setWorking(true)
      setError('')
      await onDelete(entry)
    } catch {
      setError('Could not delete this due. Check connection and try again.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!working) onClose() }}>
      <section className="modal-card delete-due-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-due-title" aria-describedby="delete-due-description" onMouseDown={(event) => event.stopPropagation()}>
        <span className="delete-warning-icon" aria-hidden="true"><AlertTriangle size={22} /></span>
        <h2 id="delete-due-title">Delete this due?</h2>
        <p id="delete-due-description">This removes it from both ledgers. This cannot be undone.</p>
        <div className="delete-due-context">
          <span>{entry.occasion}</span>
          <strong>{money.format(entry.amount)}</strong>
          <small>{entry.borrower.name} · {shortDate.format(new Date(`${entry.date}T00:00:00`))}</small>
        </div>
        <form onSubmit={submit}>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={working}>Keep due</button>
            <button className="danger-button" type="submit" disabled={working}>{working ? 'Deleting…' : 'Delete'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

function DeleteContactModal({
  person,
  onClose,
  onDelete,
}: {
  person: Person
  onClose: () => void
  onDelete: (person: Person) => Promise<void>
}) {
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  useBrowserBackDismiss(() => {
    if (!working) onClose()
  })
  useEscapeDismiss(onClose, working)

  async function submit(event: FormEvent) {
    event.preventDefault()
    try {
      setWorking(true)
      setError('')
      await onDelete(person)
    } catch (deleteError) {
      setError((deleteError as Error).message || 'Could not delete this contact. Check connection and try again.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => { if (!working) onClose() }}>
      <section className="modal-card delete-due-modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-contact-title" aria-describedby="delete-contact-description" onMouseDown={(event) => event.stopPropagation()}>
        <span className="delete-warning-icon" aria-hidden="true"><AlertTriangle size={22} /></span>
        <h2 id="delete-contact-title">Delete {person.name}?</h2>
        <p id="delete-contact-description">This removes the saved contact. This cannot be undone.</p>
        <form onSubmit={submit}>
          {error ? <p className="form-error">{error}</p> : null}
          <div className="modal-actions">
            <button className="secondary-button" type="button" onClick={onClose} disabled={working}>Keep contact</button>
            <button className="danger-button" type="submit" disabled={working}>{working ? 'Deleting…' : 'Delete contact'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

function RepaymentRequestCard({
  request,
  direction,
  remainingAmount,
  resolving,
  onResolve,
  expanded: controlledExpanded,
  onToggle,
}: {
  request: RepaymentRequest
  direction: Direction
  remainingAmount?: number
  resolving: boolean
  onResolve: (request: RepaymentRequest, decision: 'accepted' | 'rejected') => void
  expanded?: boolean
  onToggle?: () => void
}) {
  const lenderRecorded = request.recordedBy === 'lender'
  const statusLabel = lenderRecorded
    ? 'Recorded'
    : request.status === 'pending' ? 'Pending approval' : request.status === 'accepted' ? 'Accepted' : 'Rejected'
  const needsAction = request.status === 'pending' && direction === 'receivable'
  const unavailableReason = needsAction && remainingAmount !== undefined
    ? remainingAmount <= 0
      ? 'This due is already paid. Reject this outstanding request.'
      : request.amount > remainingAmount
        ? `Only ${money.format(remainingAmount)} remains. Reject this request and ask for a corrected amount.`
        : ''
    : ''
  const [localExpanded, setLocalExpanded] = useState(false)
  const expanded = controlledExpanded ?? localExpanded
  const toggleExpanded = onToggle ?? (() => setLocalExpanded((open) => !open))
  return (
    <article className={`repayment-request-card ${request.status}`}>
      <button
        className="transaction-disclosure-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={toggleExpanded}
      >
        <span className="transaction-disclosure-copy">
          <strong>{lenderRecorded ? `${request.payerName} paid` : request.payerName}</strong>
          <small>{request.method} · {shortDate.format(new Date(`${request.paidAt}T00:00:00`))}</small>
        </span>
        <span className="transaction-disclosure-value">
          <strong>{money.format(request.amount)}</strong>
          <span className={`repayment-status ${request.status}`}>{statusLabel}</span>
        </span>
        <ChevronDown className={expanded ? 'expanded' : ''} size={15} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="transaction-disclosure-body">
          <div className="repayment-request-details">
            <span><CalendarDays size={13} /> {lenderRecorded ? 'Recorded' : 'Submitted'} {dateTime.format(new Date(timestampMillis(request.createdAt)))}</span>
          </div>
          {request.note ? <p>{request.note}</p> : null}
          {request.proofScreenshots.length ? (
            <PaymentScreenshotGallery
              screenshots={request.proofScreenshots}
              label={lenderRecorded ? 'Receiver screenshot' : 'Payer screenshot'}
              compact
            />
          ) : null}
          {needsAction ? (
            <>
              {unavailableReason ? <small className="repayment-waiting">{unavailableReason}</small> : null}
              <div className="repayment-review-actions">
                <button type="button" className="repayment-reject" disabled={resolving} onClick={() => onResolve(request, 'rejected')}>
                  Reject
                </button>
                <button type="button" className="repayment-accept" disabled={resolving || Boolean(unavailableReason)} onClick={() => onResolve(request, 'accepted')}>
                  {resolving ? 'Reviewing…' : 'Accept payment'}
                </button>
              </div>
            </>
          ) : request.status === 'pending' ? (
            <small className="repayment-waiting">Waiting for lender approval.</small>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

function ReviewHistoryCard({
  review,
  expanded,
  onToggle,
}: {
  review: LedgerReviewRecord
  expanded: boolean
  onToggle: () => void
}) {
  const status = review.status === 'approved' ? 'accepted' : review.status
  return (
    <article className={`review-history-card ${status}`}>
      <button
        className="transaction-disclosure-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="transaction-disclosure-copy">
          <strong>{review.kind === 'paid' ? 'Already paid review' : 'Correction review'}</strong>
          <small>{shortDate.format(new Date(`${review.proposedDate}T00:00:00`))}</small>
        </span>
        <span className={`repayment-status ${status}`}>
          {review.status === 'approved' ? 'Accepted' : review.status === 'rejected' ? 'Rejected' : 'Pending'}
        </span>
        <ChevronDown className={expanded ? 'expanded' : ''} size={15} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="transaction-disclosure-body">
          <p>{review.note || (review.kind === 'paid' ? 'Payer screenshot submitted.' : 'Due details reviewed.')}</p>
          {review.proofScreenshots.length ? (
            <PaymentScreenshotGallery
              screenshots={review.proofScreenshots}
              label={review.kind === 'paid' ? 'Payer screenshot' : 'Review screenshot'}
              compact
            />
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

function EntryTransactionHistory({
  repayments,
  reviews,
  direction,
  onResolveRepayment,
}: {
  repayments: RepaymentRequest[]
  reviews: LedgerReviewRecord[]
  direction: Direction
  onResolveRepayment: (request: RepaymentRequest, decision: 'accepted' | 'rejected') => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null)
  const items = [
    ...repayments.map((repayment) => ({
      id: `repayment-${repayment.id}`,
      kind: 'repayment' as const,
      timestamp: timestampMillis(repayment.reviewedAt ?? repayment.createdAt),
      repayment,
    })),
    ...reviews.map((review) => ({
      id: `review-${review.id}`,
      kind: 'review' as const,
      timestamp: timestampMillis(review.resolvedAt ?? review.updatedAt ?? review.createdAt),
      review,
    })),
  ].sort((a, b) => b.timestamp - a.timestamp)

  if (!items.length) return null

  const latest = items[0]
  const latestStatus = latest.kind === 'repayment'
    ? latest.repayment.status === 'accepted' ? 'accepted' : 'rejected'
    : latest.review.status === 'approved' ? 'accepted' : 'rejected'

  function toggleHistory() {
    if (expanded) setExpandedItemId(null)
    setExpanded((open) => !open)
  }

  return (
    <section className="entry-transaction-history" aria-label="Repayment history">
      <button
        className="transaction-history-toggle"
        type="button"
        aria-expanded={expanded}
        onClick={toggleHistory}
      >
        <span className="transaction-history-icon"><History size={14} /></span>
        <span>
          <strong>Repayment history</strong>
          <small>{items.length} {items.length === 1 ? 'record' : 'records'} · latest {latestStatus}</small>
        </span>
        <span className="transaction-history-count">{items.length}</span>
        <ChevronDown className={expanded ? 'expanded' : ''} size={16} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="transaction-history-list">
          {items.map((item) => item.kind === 'repayment' ? (
            <RepaymentRequestCard
              key={item.id}
              request={item.repayment}
              direction={direction}
              resolving={false}
              onResolve={onResolveRepayment}
              expanded={expandedItemId === item.id}
              onToggle={() => setExpandedItemId((current) => current === item.id ? null : item.id)}
            />
          ) : (
            <ReviewHistoryCard
              key={item.id}
              review={item.review}
              expanded={expandedItemId === item.id}
              onToggle={() => setExpandedItemId((current) => current === item.id ? null : item.id)}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function useExpandedLedgerCardScroll(expanded: boolean) {
  const cardRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!expanded) return
    const scrollCardIntoView = () => {
      const card = cardRef.current
      const scrollContainer = card?.closest('.drawer-entries')
      if (!(card instanceof HTMLElement) || !(scrollContainer instanceof HTMLElement)) return
      if (typeof scrollContainer.scrollTo !== 'function') return
      const cardRect = card.getBoundingClientRect()
      const containerRect = scrollContainer.getBoundingClientRect()
      const viewportTop = containerRect.top + 8
      const viewportBottom = containerRect.bottom - 8
      const availableHeight = viewportBottom - viewportTop
      let nextScrollTop = scrollContainer.scrollTop

      if (cardRect.height > availableHeight || cardRect.top < viewportTop) {
        nextScrollTop += cardRect.top - viewportTop
      } else if (cardRect.bottom > viewportBottom) {
        nextScrollTop += cardRect.bottom - viewportBottom
      }

      const reduceMotion = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      scrollContainer.scrollTo({
        top: Math.max(0, nextScrollTop),
        behavior: reduceMotion ? 'auto' : 'smooth',
      })
    }

    const animationFrame = window.requestAnimationFrame(scrollCardIntoView)
    const pendingImages = Array.from(cardRef.current?.querySelectorAll('img') ?? [])
      .filter((image) => !image.complete)
    pendingImages.forEach((image) => image.addEventListener('load', scrollCardIntoView, { once: true }))

    return () => {
      window.cancelAnimationFrame(animationFrame)
      pendingImages.forEach((image) => image.removeEventListener('load', scrollCardIntoView))
    }
  }, [expanded])

  return cardRef
}

export function OpenDueCard({
  entry,
  direction,
  expanded,
  review,
  repayments,
  reviews,
  resolvingReviewId,
  resolvingRepaymentId,
  onEditDue,
  onDeleteDue,
  onOpenSplit,
  onRequestReview,
  onResolveReview,
  onRecordPayment,
  onResolveRepayment,
  onToggle,
}: {
  entry: LedgerEntry
  direction: Direction
  expanded: boolean
  review?: LedgerReview
  repayments: RepaymentRequest[]
  reviews: LedgerReviewRecord[]
  resolvingReviewId: string | null
  resolvingRepaymentId: string | null
  onEditDue: (entry: LedgerEntry) => void
  onDeleteDue: (entry: LedgerEntry) => void
  onOpenSplit: (entry: LedgerEntry) => void
  onRequestReview: (entry: LedgerEntry) => void
  onResolveReview: (review: LedgerReview, entry: LedgerEntry, decision: 'approved' | 'rejected') => void
  onRecordPayment: (entry: LedgerEntry) => void
  onResolveRepayment: (request: RepaymentRequest, decision: 'accepted' | 'rejected') => void
  onToggle: () => void
}) {
  const cardRef = useExpandedLedgerCardScroll(expanded)
  const Icon = methodIcons[entry.method]
  const splitReference = getSplitLedgerReference(entry.id)
  const pendingRepayments = repayments.filter((request) => request.status === 'pending')
  const completedRepayments = repayments.filter((request) => request.status !== 'pending')
  const completedReviews = reviews.filter((item) => item.status !== 'pending')
  const remainingAmount = entryRemainingAmount(entry)
  const originalAmount = entryOriginalAmount(entry)
  const partiallyPaid = canonicalEntryStatus(entry) === 'partially_paid'
  const attentionCount = pendingRepayments.length + (review ? 1 : 0)
  const historyCount = completedRepayments.length + completedReviews.length
  const hasHistory = Boolean(entry.historyStarted || review || repayments.length || reviews.length)

  return (
    <article ref={cardRef} className={`drawer-entry due-card ${expanded ? 'is-expanded' : ''} ${partiallyPaid ? 'drawer-entry-partial' : ''}`}>
      <button
        className="due-summary"
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="method-icon"><Icon size={17} /></span>
        <span className="drawer-entry-copy">
          <strong>{entry.occasion}</strong>
          <small>{splitReference ? 'Split · ' : ''}{entry.method} · {shortDate.format(new Date(`${entry.date}T00:00:00`))}{direction === 'payable' ? ` · ${entry.lender.name}` : ''}</small>
          {attentionCount || historyCount ? (
            <span className="due-summary-flags">
              {attentionCount ? <b className="attention">{attentionCount} needs review</b> : null}
              {historyCount ? <b className="history">{historyCount} in history</b> : null}
            </span>
          ) : null}
        </span>
        <span className="drawer-entry-balance">
          <strong className="drawer-entry-amount">{money.format(remainingAmount)}</strong>
          {partiallyPaid ? <small>{money.format(entryPaidAmount(entry))} of {money.format(originalAmount)} paid</small> : null}
        </span>
        <ChevronDown className={expanded ? 'expanded' : ''} size={17} aria-hidden="true" />
      </button>

      {expanded ? (
        <div className="due-card-details">
          {entry.screenshots?.length ? <PaymentScreenshotGallery screenshots={entry.screenshots} label="Receiver screenshot" compact /> : null}
          {review ? (
            <div className={`entry-review ${direction}`}>
              <div>
                <span className="review-status"><Flag size={13} /> Review pending</span>
                <strong>
                  {review.kind === 'amount'
                    ? `${entry.borrower.name} requested changes to this due.`
                    : `${entry.borrower.name} says this has already been paid.`}
                </strong>
                {review.note ? <p>“{review.note}”</p> : null}
                {review.proofScreenshots?.length ? (
                  <PaymentScreenshotGallery screenshots={review.proofScreenshots} label="Payer screenshot" compact />
                ) : null}
              </div>
              {direction === 'receivable' ? (
                <div className="review-actions">
                  <button type="button" disabled={resolvingReviewId === entry.id} onClick={() => onResolveReview(review, entry, 'rejected')}>Keep as is</button>
                  <button type="button" disabled={resolvingReviewId === entry.id} onClick={() => onResolveReview(review, entry, 'approved')}>
                    {review.kind === 'amount' ? 'Apply changes' : 'Confirm paid'}
                  </button>
                </div>
              ) : <small>Waiting for {entry.lender.name} to review this.</small>}
            </div>
          ) : null}
          {pendingRepayments.length ? (
            <div className="entry-repayment-list">
              {pendingRepayments.map((request) => (
                <RepaymentRequestCard
                  key={request.id}
                  request={request}
                  direction={direction}
                  remainingAmount={remainingAmount}
                  resolving={resolvingRepaymentId === request.id}
                  onResolve={onResolveRepayment}
                />
              ))}
            </div>
          ) : null}
          <EntryTransactionHistory
            repayments={completedRepayments}
            reviews={completedReviews}
            direction={direction}
            onResolveRepayment={onResolveRepayment}
          />
          {direction === 'receivable' ? (
            <div className="drawer-entry-actions">
              {!review && !pendingRepayments.length ? (
                <button className="entry-action paid-claim" type="button" onClick={() => onRecordPayment(entry)}><Banknote size={16} /> Record payment</button>
              ) : null}
              {splitReference
                ? SPLITS_ENABLED ? <button className="entry-split-action" type="button" onClick={() => onOpenSplit(entry)}><Split size={15} /> Manage split</button> : null
                : <>
                    {!review && !pendingRepayments.length ? <button className="entry-edit-action" type="button" onClick={() => onEditDue(entry)} aria-label={`Edit ${entry.occasion} due`}><Pencil size={15} /> Edit</button> : null}
                    {!hasHistory ? <button className="entry-delete-action" type="button" onClick={() => onDeleteDue(entry)} aria-label={`Delete ${entry.occasion} due`}><Trash2 size={15} /> Delete</button> : null}
                  </>}
            </div>
          ) : (
            <div className="drawer-entry-actions payer-actions">
              {!review && !pendingRepayments.length ? <button className="entry-action paid-claim" type="button" onClick={() => onRecordPayment(entry)}><CheckCircle2 size={15} /> Record payment</button> : null}
              {!review && !pendingRepayments.length ? <button className="entry-action report" type="button" onClick={() => onRequestReview(entry)}><Flag size={15} /> Report issue</button> : null}
            </div>
          )}
        </div>
      ) : null}
    </article>
  )
}

export function PaidDueCard({
  entry,
  direction,
  expanded,
  repayments,
  reviews,
  resolvingRepaymentId,
  onResolveRepayment,
  onToggle,
}: {
  entry: LedgerEntry
  direction: Direction
  expanded: boolean
  repayments: RepaymentRequest[]
  reviews: LedgerReviewRecord[]
  resolvingRepaymentId: string | null
  onResolveRepayment: (request: RepaymentRequest, decision: 'accepted' | 'rejected') => void
  onToggle: () => void
}) {
  const cardRef = useExpandedLedgerCardScroll(expanded)
  const Icon = methodIcons[entry.method]
  const splitReference = getSplitLedgerReference(entry.id)
  const pendingRepayments = repayments.filter((request) => request.status === 'pending')
  const completedRepayments = repayments.filter((request) => request.status !== 'pending')
  const completedReviews = reviews.filter((item) => item.status !== 'pending')

  return (
    <article ref={cardRef} className={`drawer-entry drawer-entry-paid ${expanded ? 'is-expanded' : ''}`}>
      <button
        className="paid-due-summary"
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <span className="method-icon"><Icon size={17} /></span>
        <span className="drawer-entry-copy">
          <strong>{entry.occasion}</strong>
          <small>{splitReference ? 'Split · ' : ''}{entry.method} · {shortDate.format(new Date(`${entry.date}T00:00:00`))}{direction === 'payable' ? ` · Recorded by ${entry.lender.name}` : ''}</small>
        </span>
        <span className="drawer-paid-amount">
          <strong className="drawer-entry-amount">{money.format(entryOriginalAmount(entry))}</strong>
          <span className="drawer-paid-status"><CheckCircle2 size={12} /> Paid</span>
        </span>
        <ChevronDown className={expanded ? 'expanded' : ''} size={17} aria-hidden="true" />
      </button>

      {expanded ? (
        <div className="paid-due-details">
          {entry.screenshots?.length ? (
            <PaymentScreenshotGallery screenshots={entry.screenshots} label="Receiver screenshot" compact />
          ) : null}
          {pendingRepayments.length ? (
            <div className="entry-repayment-list">
              {pendingRepayments.map((request) => (
                <RepaymentRequestCard
                  key={request.id}
                  request={request}
                  direction={direction}
                  remainingAmount={0}
                  resolving={resolvingRepaymentId === request.id}
                  onResolve={onResolveRepayment}
                />
              ))}
            </div>
          ) : null}
          <EntryTransactionHistory
            repayments={completedRepayments}
            reviews={completedReviews}
            direction={direction}
            onResolveRepayment={onResolveRepayment}
          />
        </div>
      ) : null}
    </article>
  )
}

function PersonDrawer({
  summary,
  direction,
  pendingReviews,
  repaymentRequests,
  reviewHistory,
  resolvingReviewId,
  resolvingRepaymentId,
  onClose,
  onAddDue,
  onEditDue,
  onDeleteContact,
  onDeleteDue,
  onOpenSplit,
  onRequestReview,
  onResolveReview,
  onRecordPayment,
  onRecordBulkPayment,
  onResolveRepayment,
}: {
  summary: ContactSummary
  direction: Direction
  pendingReviews: Map<string, LedgerReview>
  repaymentRequests: Map<string, RepaymentRequest[]>
  reviewHistory: Map<string, LedgerReviewRecord[]>
  resolvingReviewId: string | null
  resolvingRepaymentId: string | null
  onClose: () => void
  onAddDue: (person: Person) => void
  onEditDue: (entry: LedgerEntry) => void
  onDeleteContact: (person: Person) => void
  onDeleteDue: (entry: LedgerEntry) => void
  onOpenSplit: (entry: LedgerEntry) => void
  onRequestReview: (entry: LedgerEntry) => void
  onResolveReview: (review: LedgerReview, entry: LedgerEntry, decision: 'approved' | 'rejected') => void
  onRecordPayment: (entry: LedgerEntry) => void
  onRecordBulkPayment: () => void
  onResolveRepayment: (request: RepaymentRequest, decision: 'accepted' | 'rejected') => void
}) {
  const openDueEntries = sortLedgerEntriesOldestFirst(
    summary.entries.filter((entry) => !isPaidEntry(entry)),
  )
  const paidDueEntries = sortLedgerEntriesOldestFirst(summary.entries.filter(isPaidEntry))
  const paidTotal = paidDueEntries.reduce((sum, entry) => sum + entryOriginalAmount(entry), 0)
  const firstName = summary.person.name.split(' ')[0]
  const sheetRef = useRef<HTMLElement>(null)
  const closeTimerRef = useRef<number | null>(null)
  const dragStartRef = useRef({ y: 0, time: 0 })
  const dragYRef = useRef(0)
  const [dragging, setDragging] = useState(false)
  const [closing, setClosing] = useState(false)
  const [expandedEntryId, setExpandedEntryId] = useState<string | null>(null)
  const [paidExpanded, setPaidExpanded] = useState(false)
  const [expandedPaidEntryId, setExpandedPaidEntryId] = useState<string | null>(null)
  const canDeleteContact = canDeleteContactSummary(summary)

  function closeSheet() {
    if (closing) return
    setClosing(true)
    setDragging(false)
    closeTimerRef.current = window.setTimeout(onClose, 160)
  }

  useBrowserBackDismiss(() => closeSheet())

  function startDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || closing) return
    dragStartRef.current = { y: event.clientY, time: performance.now() }
    dragYRef.current = 0
    setDragging(true)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closing) return
    const nextDragY = Math.max(0, event.clientY - dragStartRef.current.y)
    dragYRef.current = nextDragY
    sheetRef.current?.style.setProperty('--sheet-drag-y', `${nextDragY}px`)
  }

  function finishDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragging || closing) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    const elapsed = Math.max(performance.now() - dragStartRef.current.time, 1)
    const velocity = dragYRef.current / elapsed
    if (dragYRef.current > Math.min(130, window.innerHeight * 0.16) || (dragYRef.current > 28 && velocity > 0.55)) {
      closeSheet()
      return
    }
    dragYRef.current = 0
    setDragging(false)
    sheetRef.current?.style.setProperty('--sheet-drag-y', '0px')
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sheetRef.current?.focus()

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeSheet()
    }
    window.addEventListener('keydown', closeOnEscape)

    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', closeOnEscape)
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    }
  }, [])

  return (
    <div className={`drawer-backdrop ${closing ? 'closing' : ''}`} onPointerDown={(event) => { if (event.target === event.currentTarget) closeSheet() }} role="presentation">
      <aside
        ref={sheetRef}
        className={`person-drawer ${dragging ? 'dragging' : ''} ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="person-ledger-title"
        tabIndex={-1}
        style={{ '--sheet-drag-y': '0px' } as CSSProperties}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <button
          className="drawer-grabber"
          type="button"
          aria-label="Drag down to close details"
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        ><span /></button>
        <header className="drawer-topbar">
          <button className="drawer-back" onClick={closeSheet} aria-label="Close details"><X size={18} /></button>
          <div className="drawer-person-title">
            <Avatar person={summary.person} size="sm" />
            <span className="drawer-person-copy">
              <strong id="person-ledger-title">{summary.person.name}</strong>
              <small>{formatPhone(summary.person.phone)}</small>
            </span>
          </div>
          {direction === 'receivable' ? (
            <div className="drawer-topbar-actions">
              {summary.openCount ? (
                <button className="drawer-quick-add drawer-record-payment" type="button" onClick={onRecordBulkPayment} aria-label={`Record payment from ${summary.person.name}`}>
                  <Banknote size={16} /> Record payment
                </button>
              ) : null}
              {summary.openCount ? (
                <button className="drawer-quick-add" type="button" onClick={() => onAddDue(summary.person)} aria-label={`Add due for ${summary.person.name}`}>
                  <Plus size={16} /> Add due
                </button>
              ) : null}
              {canDeleteContact ? (
                <button
                  className="drawer-delete-contact"
                  type="button"
                  onClick={() => onDeleteContact(summary.person)}
                  aria-label={`Delete ${summary.person.name}`}
                  title="Delete contact"
                >
                  <Trash2 size={17} />
                </button>
              ) : null}
            </div>
          ) : <span className="drawer-topbar-spacer" aria-hidden="true" />}
        </header>
        <div className="drawer-entries">
          <div className={`drawer-section-title ${!summary.openCount && direction === 'receivable' ? 'receivable-empty-title' : ''}`}>
            <div>
              <h3>{direction === 'receivable' ? `Payments expected from ${firstName}` : `Payments expected by ${firstName}`}</h3>
            </div>
            {summary.openCount ? (
              <span className="drawer-section-total" aria-label={`${money.format(summary.total)} across ${summary.openCount} open ${summary.openCount === 1 ? 'due' : 'dues'}`}>
                {money.format(summary.total)}
              </span>
            ) : null}
          </div>
          {!summary.openCount ? (
            <div className={`drawer-empty-ledger ${direction === 'receivable' ? 'receivable-empty' : ''}`}>
              {direction === 'receivable' ? (
                <button className="drawer-quick-add drawer-empty-add" type="button" onClick={() => onAddDue(summary.person)} aria-label={`Add due for ${summary.person.name}`}>
                  <Plus size={16} /> Add due
                </button>
              ) : (
                <>
                  <ReceiptText size={21} />
                  <strong>No dues yet</strong>
                  <span>New dues assigned to you appear here.</span>
                </>
              )}
            </div>
          ) : null}
          <div className="drawer-entry-list">
            {openDueEntries.map((entry) => (
              <OpenDueCard
                key={entry.id}
                entry={entry}
                direction={direction}
                expanded={expandedEntryId === entry.id}
                review={pendingReviews.get(entry.id)}
                repayments={repaymentRequests.get(entry.id) ?? []}
                reviews={reviewHistory.get(entry.id) ?? []}
                resolvingReviewId={resolvingReviewId}
                resolvingRepaymentId={resolvingRepaymentId}
                onEditDue={onEditDue}
                onDeleteDue={onDeleteDue}
                onOpenSplit={onOpenSplit}
                onRequestReview={onRequestReview}
                onResolveReview={onResolveReview}
                onRecordPayment={onRecordPayment}
                onResolveRepayment={onResolveRepayment}
                onToggle={() => setExpandedEntryId((current) => current === entry.id ? null : entry.id)}
              />
            ))}
          </div>
          {paidDueEntries.length ? (
            <section className="drawer-paid-history" aria-labelledby="paid-dues-title">
              <button
                className="drawer-section-title drawer-paid-title paid-history-toggle"
                type="button"
                aria-expanded={paidExpanded}
                onClick={() => {
                  if (paidExpanded) setExpandedPaidEntryId(null)
                  setPaidExpanded((open) => !open)
                }}
              >
                <div>
                  <h3 id="paid-dues-title">
                    {direction === 'receivable'
                      ? `Payments already received from ${firstName}`
                      : `Payments already sent to ${firstName}`}
                  </h3>
                </div>
                <span className="drawer-section-total" aria-label={`${money.format(paidTotal)} across ${paidDueEntries.length} paid ${paidDueEntries.length === 1 ? 'due' : 'dues'}`}>
                  {money.format(paidTotal)}
                </span>
                <ChevronDown className={paidExpanded ? 'expanded' : ''} size={17} aria-hidden="true" />
              </button>
              {paidExpanded ? <div className="drawer-entry-list">
                {paidDueEntries.map((entry) => (
                  <PaidDueCard
                    key={entry.id}
                    entry={entry}
                    direction={direction}
                    expanded={expandedPaidEntryId === entry.id}
                    repayments={repaymentRequests.get(entry.id) ?? []}
                    reviews={reviewHistory.get(entry.id) ?? []}
                    resolvingRepaymentId={resolvingRepaymentId}
                    onResolveRepayment={onResolveRepayment}
                    onToggle={() => setExpandedPaidEntryId((current) => current === entry.id ? null : entry.id)}
                  />
                ))}
              </div> : null}
            </section>
          ) : null}
        </div>
      </aside>
    </div>
  )
}

const GmailPanel = lazy(() => import('./gmail/GmailPanel'))
const GmailSettings = lazy(async () => ({ default: (await import('./gmail/GmailPanel')).GmailSettings }))

function GmailDialog({ uid, connections, onChange, onClose }: AccountSettings & {
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useBrowserBackDismiss(onClose)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  return <dialog className="modal-card mail-dialog" ref={ref} aria-labelledby="mail-title"
    onCancel={onClose} onClick={event => {
      if (event.target !== event.currentTarget) return
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
    }}>
    <div className="modal-header">
      <h2 id="mail-title">Gmail connection</h2>
      <button className="icon-button" type="button" onClick={onClose} aria-label="Close Gmail settings"><X size={20} /></button>
    </div>
    <Suspense fallback={<p role="status">Opening Gmail settings…</p>}>
      <GmailSettings uid={uid} connections={connections} onChange={onChange} />
    </Suspense>
  </dialog>
}

function TallyBackApp({ profile, uid }: { profile: Person; uid: string }) {
  const [currentUser, setCurrentUser] = useState(profile)
  const [entries, setEntries] = useState<LedgerEntry[]>([])
  const [contacts, setContacts] = useState<SavedContact[]>([])
  const [dataLoading, setDataLoading] = useState(true)
  const [contactsLoading, setContactsLoading] = useState(true)
  const [activitiesLoading, setActivitiesLoading] = useState(true)
  const [ledgerError, setLedgerError] = useState(false)
  const [activityError, setActivityError] = useState(false)
  const [direction, setDirection] = useState<Direction>('receivable')
  const [view, setViewState] = useState<View>(() => viewFromPath(window.location.pathname))
  const [search, setSearch] = useState('')

  function setView(nextView: View, splitId?: string) {
    setViewState(nextView)
    const path = splitId ? `/splits/${splitId}` : VIEW_PATHS[nextView]
    if (window.location.pathname === path) return
    // An open split editor (/splits/<slug>) already belongs to Splits.
    if (nextView === 'splits' && !splitId && splitIdFromEditorPath(window.location.pathname)) return
    // A sheet closing as we switch leaves its history entry behind; take it over instead of stacking on it.
    if (window.history.state?.tallyBackDismissLayer) window.history.replaceState(null, '', path)
    else window.history.pushState(null, '', path)
  }

  useEffect(() => {
    // Show the section's own URL (e.g. / becomes /dues) without adding a back-button step.
    const initialView = viewFromPath(window.location.pathname)
    const initialPath = initialView === 'splits' && splitIdFromEditorPath(window.location.pathname)
      ? window.location.pathname
      : VIEW_PATHS[initialView]
    if (window.location.pathname !== initialPath) {
      window.history.replaceState(window.history.state, '', `${initialPath}${window.location.search}${window.location.hash}`)
    }
    const syncViewWithUrl = () => setViewState(viewFromPath(window.location.pathname))
    window.addEventListener('popstate', syncViewWithUrl)
    return () => window.removeEventListener('popstate', syncViewWithUrl)
  }, [])
  const [showAddPerson, setShowAddPerson] = useState(false)
  const [addDuePerson, setAddDuePerson] = useState<Person | null>(null)
  const [editEntryTarget, setEditEntryTarget] = useState<LedgerEntry | null>(null)
  const [reviewIntent, setReviewIntent] = useState<LedgerEntry | null>(null)
  const [reviewRecords, setReviewRecords] = useState<LedgerReviewRecord[]>([])
  const [repaymentIntent, setRepaymentIntent] = useState<{ entry: LedgerEntry; mode: 'request' | 'record' } | null>(null)
  const [bulkPaymentOpen, setBulkPaymentOpen] = useState(false)
  const [repaymentPayeeUpi, setRepaymentPayeeUpi] = useState<{ phone: string; upiId: string | null } | null>(null)
  const [myUpiId, setMyUpiId] = useState<string | null | undefined>(undefined)
  const [upiIdModalOpen, setUpiIdModalOpen] = useState(false)
  const [repaymentRequests, setRepaymentRequests] = useState<RepaymentRequest[]>([])
  const [activities, setActivities] = useState<LedgerActivity[]>([])
  const [deleteEntryTarget, setDeleteEntryTarget] = useState<LedgerEntry | null>(null)
  const [deleteContactTarget, setDeleteContactTarget] = useState<Person | null>(null)
  const [resolvingReviewId, setResolvingReviewId] = useState<string | null>(null)
  const [resolvingRepaymentId, setResolvingRepaymentId] = useState<string | null>(null)
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null)
  const [toast, setToast] = useState('')
  const [profileOpen, setProfileOpen] = useState(false)
  const [gmailOpen, setGmailOpen] = useState(false)
  const [gmailConnections, setGmailConnections] = useState<GmailConnection[]>([])
  useEffect(() => {
    if (!import.meta.env.VITE_GMAIL_OFFLINE_CLIENT_ID) return
    const controller = new AbortController()
    let running = false
    async function restore() {
      if (running || document.hidden) return
      running = true
      try {
        const { restoreAccounts } = await import('./gmail/sync')
        const accounts = await restoreAccounts(uid,controller.signal)
        if (!controller.signal.aborted) setGmailConnections(current => accounts.map(next =>
          current.find(old => old.savedId === next.savedId && old.expired === next.expired) ?? next))
      } catch {
        if (!controller.signal.aborted) setToast('Gmail sync unavailable. Check your connection and reopen your profile.')
      } finally { running = false }
    }
    void restore()
    document.addEventListener('visibilitychange',restore)
    window.addEventListener('online',restore)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange',restore)
      window.removeEventListener('online',restore)
    }
  }, [uid, gmailOpen])
  const endGmail = useCallback((message: string, expired?: GmailConnection) => {
    setGmailConnections(current => expired?.savedId
      ? current.map(account => account === expired ? {...account, expired:true} : account)
      : expired ? current.filter(account => account !== expired) : [])
    setToast(message)
  }, [])
  const [signingOutAll, setSigningOutAll] = useState(false)
  const profileMenuRef = useRef<HTMLDivElement>(null)
  const ledgerGridRef = useRef<HTMLDivElement>(null)
  const pullStartYRef = useRef<number | null>(null)
  const pullDistanceRef = useRef(0)
  const [pullDistance, setPullDistance] = useState(0)
  const [pullRefreshing, setPullRefreshing] = useState(false)
  const contactPickerAvailable = canPickDeviceContacts()

  useEffect(() => {
    const ledgerGrid = ledgerGridRef.current
    if (view !== 'ledger') return
    if (!ledgerGrid) return
    const activeLedgerGrid = ledgerGrid

    function resetPull() {
      pullStartYRef.current = null
      pullDistanceRef.current = 0
      setPullDistance(0)
    }

    function handleTouchStart(event: TouchEvent) {
      if (pullRefreshing || window.scrollY > 0 || activeLedgerGrid.scrollTop > 0 || event.touches.length !== 1) return
      pullStartYRef.current = event.touches[0].clientY
      pullDistanceRef.current = 0
    }

    function handleTouchMove(event: TouchEvent) {
      if (pullRefreshing || pullStartYRef.current === null || event.touches.length !== 1) return
      if (window.scrollY > 0 || activeLedgerGrid.scrollTop > 0) {
        resetPull()
        return
      }

      const movement = event.touches[0].clientY - pullStartYRef.current
      if (movement <= 0) {
        pullDistanceRef.current = 0
        setPullDistance(0)
        return
      }

      event.preventDefault()
      const dampedDistance = Math.min(78, movement * 0.42)
      pullDistanceRef.current = dampedDistance
      setPullDistance(dampedDistance)
    }

    function handleTouchEnd() {
      if (pullRefreshing || pullStartYRef.current === null) return
      const shouldRefresh = pullDistanceRef.current >= 52
      pullStartYRef.current = null
      pullDistanceRef.current = 0

      if (!shouldRefresh) {
        setPullDistance(0)
        return
      }

      setPullRefreshing(true)
      setPullDistance(40)
      window.setTimeout(() => window.location.reload(), 180)
    }

    ledgerGrid.addEventListener('touchstart', handleTouchStart, { passive: true })
    ledgerGrid.addEventListener('touchmove', handleTouchMove, { passive: false })
    ledgerGrid.addEventListener('touchend', handleTouchEnd, { passive: true })
    ledgerGrid.addEventListener('touchcancel', resetPull, { passive: true })

    return () => {
      ledgerGrid.removeEventListener('touchstart', handleTouchStart)
      ledgerGrid.removeEventListener('touchmove', handleTouchMove)
      ledgerGrid.removeEventListener('touchend', handleTouchEnd)
      ledgerGrid.removeEventListener('touchcancel', resetPull)
    }
  }, [view])

  useEffect(() => {
    if (!currentUser) {
      setEntries([])
      setDataLoading(false)
      return
    }

    const firebaseAuth = auth
    if (!firebaseAuth?.currentUser || !isFirebaseConfigured) {
      setDataLoading(false)
      return
    }

    setDataLoading(true)
    return subscribeToEntries(
      currentUser.phone,
      (cloudEntries) => {
        setEntries(cloudEntries)
        setDataLoading(false)
      },
      (error) => {
        console.error('[ledger/listener]', {
          code: (error as { code?: string }).code,
          message: error.message,
        })
        setDataLoading(false)
        setLedgerError(true)
      },
    )
  }, [currentUser])

  useEffect(() => {
    const firebaseUser = auth?.currentUser
    if (!currentUser || !firebaseUser || !isFirebaseConfigured) {
      setRepaymentRequests([])
      return
    }

    return subscribeToRepaymentRequests(
      currentUser.phone,
      setRepaymentRequests,
      (error) => {
        console.error('[repayments/listener]', error)
        setToast('Could not sync repayment requests. Refresh and retry.')
      },
    )
  }, [currentUser])

  useEffect(() => {
    const firebaseUser = auth?.currentUser
    if (!currentUser || !firebaseUser || !isFirebaseConfigured) {
      setActivities([])
      setActivitiesLoading(false)
      return
    }

    setActivitiesLoading(true)
    return subscribeToActivities(
      currentUser.phone,
      (nextActivities) => {
        setActivities(nextActivities)
        setActivitiesLoading(false)
      },
      (error) => {
        console.error('[activity/listener]', error)
        setActivitiesLoading(false)
        setActivityError(true)
      },
    )
  }, [currentUser])

  useEffect(() => {
    const firebaseUser = auth?.currentUser
    if (!currentUser || !firebaseUser || !isFirebaseConfigured) {
      setContacts([])
      setContactsLoading(false)
      return
    }

    setContactsLoading(true)
    return subscribeToContacts(
      firebaseUser.uid,
      (savedContacts) => {
        setContacts(savedContacts)
        setContactsLoading(false)
      },
      (error) => {
        console.error('[contacts/listener]', error)
        setContactsLoading(false)
        setToast('Could not sync saved contacts. Refresh and try again.')
      },
    )
  }, [currentUser])

  useEffect(() => {
    const firebaseUser = auth?.currentUser
    if (!currentUser || !firebaseUser || !isFirebaseConfigured) {
      setReviewRecords([])
      return
    }

    return subscribeToReviewRecords(
      currentUser.phone,
      setReviewRecords,
      (error) => console.error('[reviews/listener]', error),
    )
  }, [currentUser])

  useEffect(() => {
    if (!currentUser?.phone || !auth?.currentUser || !isFirebaseConfigured) {
      setMyUpiId(undefined)
      return
    }
    let cancelled = false
    getUpiId(currentUser.phone)
      .then((upiId) => { if (!cancelled) setMyUpiId(upiId) })
      .catch((error) => {
        console.error('[upi/profile]', error)
        if (!cancelled) setMyUpiId(null)
      })
    return () => { cancelled = true }
  }, [currentUser?.phone])

  useEffect(() => {
    if (repaymentIntent?.mode !== 'request') return
    const lenderPhone = repaymentIntent.entry.lender.phone
    let cancelled = false
    getUpiId(lenderPhone)
      .then((upiId) => { if (!cancelled) setRepaymentPayeeUpi({ phone: lenderPhone, upiId }) })
      .catch((error) => {
        console.error('[upi/payee]', error)
        if (!cancelled) setRepaymentPayeeUpi({ phone: lenderPhone, upiId: null })
      })
    return () => { cancelled = true }
  }, [repaymentIntent])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3200)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!profileOpen) return
    const closeOutsideProfile = (event: PointerEvent) => {
      if (!profileMenuRef.current?.contains(event.target as Node)) setProfileOpen(false)
    }
    const closeProfileOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setProfileOpen(false)
    }
    document.addEventListener('pointerdown', closeOutsideProfile)
    window.addEventListener('keydown', closeProfileOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutsideProfile)
      window.removeEventListener('keydown', closeProfileOnEscape)
    }
  }, [profileOpen])

  const userPhone = normalizePhone(currentUser?.phone ?? '')
  const ledgerTotals = useMemo(() => outstandingTotals(entries, userPhone), [entries, userPhone])
  const ledgerLoading = dataLoading || contactsLoading
  const activityLoading = dataLoading || activitiesLoading
  const relevantEntries = useMemo(() => {
    if (!currentUser) return []
    return entries.filter((entry) =>
      direction === 'receivable'
        ? normalizePhone(entry.lender.phone) === userPhone
        : normalizePhone(entry.borrower.phone) === userPhone,
    )
  }, [currentUser, direction, entries, userPhone])

  const contactsByPhone = useMemo(
    () => new Map(contacts.map((contact) => [normalizePhone(contact.phone), contact])),
    [contacts],
  )

  const pendingReviews = useMemo(() => {
    const pending = new Map<string, LedgerReview>()
    entries.forEach((entry) => {
      if (entry.review?.status === 'pending') pending.set(entry.id, entry.review)
    })
    return pending
  }, [entries])

  const repaymentsByDue = useMemo(() => {
    const grouped = new Map<string, RepaymentRequest[]>()
    repaymentRequests.forEach((request) => {
      const current = grouped.get(request.dueId) ?? []
      current.push(request)
      grouped.set(request.dueId, current)
    })
    grouped.forEach((requests) => requests.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)))
    return grouped
  }, [repaymentRequests])

  const reviewRecordsByDue = useMemo(() => {
    const grouped = new Map<string, LedgerReviewRecord[]>()
    reviewRecords.forEach((review) => {
      const current = grouped.get(review.entryId) ?? []
      current.push(review)
      grouped.set(review.entryId, current)
    })
    grouped.forEach((reviews) => reviews.sort((a, b) => timestampMillis(b.createdAt) - timestampMillis(a.createdAt)))
    return grouped
  }, [reviewRecords])

  const incomingReviewEntries = useMemo(() => entries.filter((entry) => (
    normalizePhone(entry.lender.phone) === userPhone
      && !isPaidEntry(entry)
      && pendingReviews.has(entry.id)
  )), [entries, pendingReviews, userPhone])

  const incomingRepayments = useMemo(() => repaymentRequests.filter((request) => (
    request.status === 'pending'
    && normalizePhone(request.lenderPhone) === userPhone
  )), [repaymentRequests, userPhone])

  const allSummaries = useMemo(() => {
    const grouped = new Map<string, ContactSummary>()

    if (direction === 'receivable') {
      contacts.forEach((contact) => {
        const key = normalizePhone(contact.phone)
        if (!key || key === userPhone) return
        grouped.set(key, {
          person: contact,
          total: 0,
          openCount: 0,
          pendingCount: 0,
          entries: [],
        })
      })
    }

    relevantEntries.forEach((entry) => {
      const entryPerson = direction === 'receivable' ? entry.borrower : entry.lender
      const key = normalizePhone(entryPerson.phone)
      const displayPerson = contactsByPhone.get(key) ?? entryPerson
      const existing = grouped.get(key) ?? {
        person: displayPerson,
        total: 0,
        openCount: 0,
        pendingCount: 0,
        entries: [],
      }
      existing.entries.push(entry)
      if (pendingReviews.has(entry.id)) existing.pendingCount += 1
      existing.pendingCount += (repaymentsByDue.get(entry.id) ?? []).filter((request) => request.status === 'pending').length
      const remainingAmount = entryRemainingAmount(entry)
      if (remainingAmount > 0) {
        existing.total += remainingAmount
        existing.openCount += 1
      }
      grouped.set(key, existing)
    })
    return [...grouped.values()]
      .filter((summary) => shouldShowContactSummary(
        summary,
        direction,
        contactsByPhone.has(normalizePhone(summary.person.phone)),
      ))
      .sort((a, b) => b.total - a.total || a.person.name.localeCompare(b.person.name))
  }, [contacts, contactsByPhone, direction, pendingReviews, relevantEntries, repaymentsByDue, userPhone])

  const summaries = useMemo(() => {
    const queryText = search.trim().toLowerCase()
    if (!queryText) return allSummaries
    const numberQuery = /^[+0-9() .-]+$/.test(queryText)
      ? parseIndianMobileNumber(queryText) || queryText.replace(/\D/g, '')
      : ''
    return allSummaries.filter((summary) => (
      summary.person.name.toLowerCase().includes(queryText)
      || Boolean(numberQuery && normalizePhone(summary.person.phone).includes(numberQuery))
    ))
  }, [allSummaries, search])

  const selectedSummary = allSummaries.find((item) => normalizePhone(item.person.phone) === selectedPhone)

  const activityItems = useMemo<ActivityItem[]>(() => {
    const items: ActivityItem[] = []
    const explicitKeys = new Set<string>()

    activities.forEach((activity) => {
      const belongsToDirection = direction === 'receivable'
        ? normalizePhone(activity.lenderPhone) === userPhone
        : normalizePhone(activity.borrowerPhone) === userPhone
      if (!belongsToDirection) return
      explicitKeys.add(`${activity.type}:${activity.sourceId}`)
      items.push({
        id: `activity-${activity.id}`,
        timestamp: timestampMillis(activity.occurredAt),
        kind: 'activity',
        activity,
      })
    })

    relevantEntries.forEach((entry) => {
      if (!explicitKeys.has(`due_created:${entry.id}`)) {
        items.push({
          id: `entry-${entry.id}`,
          timestamp: timestampMillis(entry.createdAt ?? entry.settledAt ?? `${entry.date}T00:00:00`),
          kind: 'entry',
          entry,
        })
      }
      if (entry.splitEditedAt && getSplitLedgerReference(entry.id)) {
        const timestamp = timestampMillis(entry.splitEditedAt)
        items.push({
          id: `split-edit-${entry.id}`,
          timestamp,
          kind: 'activity',
          activity: {
            id: `split-edit-${entry.id}`,
            dueId: entry.id,
            sourceId: entry.id,
            type: 'due_edited',
            actorUid: entry.createdBy ?? '',
            actorPhone: entry.lender.phone,
            actorName: entry.lender.name,
            lender: entry.lender,
            borrower: entry.borrower,
            lenderPhone: entry.lender.phone,
            borrowerPhone: entry.borrower.phone,
            participantPhones: [entry.lender.phone, entry.borrower.phone],
            amount: entryOriginalAmount(entry),
            eventDate: entry.date,
            method: entry.method,
            note: '',
            status: canonicalEntryStatus(entry),
            occurredAt: entry.splitEditedAt,
          },
        })
      }
    })

    reviewRecords.forEach((review) => {
      const belongsToDirection = direction === 'receivable'
        ? normalizePhone(review.lenderPhone) === userPhone
        : normalizePhone(review.borrowerPhone) === userPhone
      if (!belongsToDirection) return
      const requestType = review.kind === 'paid' ? 'repayment_submitted' : 'mistake_reported'
      if (!explicitKeys.has(`${requestType}:${review.id}`)) items.push({
        id: `review-request-${review.id}`,
        timestamp: timestampMillis(review.createdAt),
        kind: 'review-request',
        review,
      })
      if (review.status !== 'pending') {
        const resolutionType = review.kind === 'paid'
          ? review.status === 'approved' ? 'repayment_accepted' : 'repayment_rejected'
          : review.status === 'approved' ? 'correction_accepted' : 'correction_rejected'
        if (!explicitKeys.has(`${resolutionType}:${review.id}`)) items.push({
          id: `review-resolution-${review.id}`,
          timestamp: timestampMillis(review.resolvedAt ?? review.updatedAt),
          kind: 'review-resolution',
          review,
        })
      }
    })

    repaymentRequests.forEach((repayment) => {
      const belongsToDirection = direction === 'receivable'
        ? normalizePhone(repayment.lenderPhone) === userPhone
        : normalizePhone(repayment.borrowerPhone) === userPhone
      if (!belongsToDirection) return
      if (repayment.recordedBy !== 'lender' && !explicitKeys.has(`repayment_submitted:${repayment.id}`)) items.push({
        id: `repayment-request-${repayment.id}`,
        timestamp: timestampMillis(repayment.createdAt),
        kind: 'repayment-request',
        repayment,
      })
      const resolutionType = repayment.recordedBy === 'lender' && repayment.status === 'accepted'
        ? 'payment_recorded'
        : `repayment_${repayment.status}`
      if (repayment.status !== 'pending' && !explicitKeys.has(`${resolutionType}:${repayment.id}`)) {
        items.push({
          id: `repayment-resolution-${repayment.id}`,
          timestamp: timestampMillis(repayment.reviewedAt),
          kind: 'repayment-resolution',
          repayment,
        })
      }
    })

    return items.sort((a, b) => b.timestamp - a.timestamp)
  }, [activities, direction, relevantEntries, repaymentRequests, reviewRecords, userPhone])

  async function logout() {
    if (auth) await signOutOfFirebase(auth)
  }

  async function logoutAllDevices() {
    if (signingOutAll) return
    setSigningOutAll(true)
    try {
      await signOutAllDevices()
      await logout()
    } catch (error) {
      setToast(actionableFirebaseError(error, 'Could not sign out all devices. Check your connection and retry.'))
    } finally {
      setSigningOutAll(false)
    }
  }

  async function saveMailPayment(data: GmailImport) {
    const user = auth?.currentUser
    if (!user || user.uid !== uid || await getAuthenticatedPhone(user, true) !== toE164(currentUser.phone)) {
      throw new Error('Check your signed-in number.')
    }
    if (auth?.currentUser !== user) throw new Error('Account changed.')
    if (data.entry) {
      const action = data.direction === 'credit' ? saveLenderPayment : sendRepayment
      await action(data.entry, { amount: data.amount, method: data.method, paidAt: data.date,
        note: '', importKey: data.key, proofFiles: [data.image] })
      return
    }
    if (data.direction !== 'debit' || !data.occasion) throw new Error('Check your loan details.')
    const id = crypto.randomUUID()
    const screenshots = await uploadPaymentScreenshots(id, uid, [data.image])
    try {
      if (auth?.currentUser !== user) throw new Error('Account changed.')
      await saveEntry({ id, amount: data.amount, method: data.method, occasion: data.occasion, date: data.date,
        borrower: data.contact, lender: currentUser, status: 'open', screenshots }, data.key)
    } catch (error) {
      await deletePaymentScreenshots(screenshots)
      throw error
    }
  }

  async function saveEntry(entry: LedgerEntry, importKey?: string) {
    try {
      if (auth?.currentUser) {
        const creatorUid = auth.currentUser.uid
        await createFirebaseEntry(entry, creatorUid, importKey)
        setEntries((currentEntries) => [
          {
            ...entry,
            originalAmount: entry.amount,
            paidAmount: 0,
            remainingAmount: entry.amount,
            status: 'open',
            historyStarted: false,
            createdBy: creatorUid,
          },
          ...currentEntries.filter((currentEntry) => currentEntry.id !== entry.id),
        ])
      } else {
        throw new Error('Sign in required')
      }
      setDirection('receivable')
      setView('ledger')
      setAddDuePerson(null)
      setToast('Entry saved. Both sides now share the same record.')
    } catch (error) {
      const details = firebaseErrorDetails(error)
      console.error('[TallyBack] Ledger write failed', {
        code: details.code,
        message: details.message,
        entryId: entry.id,
        uid: auth?.currentUser?.uid ?? '',
      })
      setToast('Could not save this entry. Please try again.')
      throw error
    }
  }

  async function updateEntry(entry: LedgerEntry) {
    try {
      if (!auth?.currentUser) throw new Error('Sign in required')
      if (!currentUser) throw new Error('Profile unavailable')
      await updateFirebaseEntry(entry, auth.currentUser.uid, currentUser)
      const paidAmount = entryPaidAmount(entry)
      const remainingAmount = Math.max(0, entry.amount - paidAmount)
      const status = remainingAmount === 0 ? 'paid' : paidAmount > 0 ? 'partially_paid' : 'open'
      setEntries((currentEntries) => currentEntries.map((currentEntry) => (
        currentEntry.id === entry.id
          ? { ...currentEntry, ...entry, originalAmount: entry.amount, paidAmount, remainingAmount, status }
          : currentEntry
      )))
      setEditEntryTarget(null)
      setToast('Due updated in both ledgers.')
    } catch (error) {
      setToast('Could not update this due. Please try again.')
      throw error
    }
  }

  async function deleteDue(entry: LedgerEntry) {
    if (getSplitLedgerReference(entry.id)) throw new Error('Manage split dues from Splits.')
    if (
      entry.historyStarted
      || entry.review
      || (repaymentsByDue.get(entry.id)?.length ?? 0) > 0
      || (reviewRecordsByDue.get(entry.id)?.length ?? 0) > 0
    ) {
      throw new Error('Dues with payment or review history cannot be deleted.')
    }
    await deleteFirebaseEntry(entry.id)

    if (entry.screenshots?.length) {
      try {
        await deletePaymentScreenshots(entry.screenshots)
      } catch (error) {
        console.warn('[ledger/delete/screenshots]', error)
      }
    }

    setEntries((current) => current.filter((item) => item.id !== entry.id))
    setDeleteEntryTarget(null)
    if (reviewIntent?.id === entry.id) setReviewIntent(null)
    setToast('Due deleted from both ledgers.')
  }

  async function deleteContact(person: Person) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser) throw new Error('Sign in required.')
    const phone = normalizePhone(person.phone)
    const hasAnyDue = entries.some((entry) => (
      normalizePhone(entry.lender.phone) === userPhone
      && normalizePhone(entry.borrower.phone) === phone
    ))
    if (hasAnyDue) throw new Error('Contacts with current or paid dues cannot be deleted.')

    await deleteFirebaseContact(firebaseUser.uid, phone)
    setContacts((current) => current.filter((contact) => normalizePhone(contact.phone) !== phone))
    setSelectedPhone(null)
    setDeleteContactTarget(null)
    setToast(`${person.name} deleted.`)
  }

  async function sendReviewRequest(entry: LedgerEntry, submission: ReviewSubmissionDraft) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser) throw new Error('Sign in required')
    const { proofFiles, ...draft } = submission
    let proofScreenshots: PaymentScreenshot[] = []
    try {
      if (proofFiles.length) {
        proofScreenshots = await uploadPaymentScreenshots(entry.id, firebaseUser.uid, proofFiles)
      }
      await createReviewRequest(entry, firebaseUser.uid, { ...draft, proofScreenshots })
      setToast(draft.kind === 'paid' ? 'Payer screenshot sent for confirmation.' : 'Correction sent for review.')
    } catch (error) {
      if (proofScreenshots.length) {
        try {
          await deletePaymentScreenshots(proofScreenshots)
        } catch (cleanupError) {
          console.warn('[review/proof/cleanup]', cleanupError)
        }
      }
      throw error
    }
  }

  async function sendRepayment(entry: LedgerEntry, submission: RepaymentSubmissionDraft) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser || !currentUser) throw new Error('Sign in again before recording payment.')
    const { proofFiles, ...draft } = submission
    let proofScreenshots: PaymentScreenshot[] = []
    try {
      const authenticatedPhone = await getAuthenticatedPhone(firebaseUser, true)
      if (authenticatedPhone !== toE164(entry.borrower.phone)) {
        throw new Error('Signed-in number does not match borrower on this due.')
      }
      proofScreenshots = await uploadPaymentScreenshots(entry.id, firebaseUser.uid, proofFiles)
      await createRepaymentRequest(entry, firebaseUser.uid, currentUser, { ...draft, proofScreenshots })
      setToast('Payment sent to lender for approval.')
    } catch (error) {
      if (proofScreenshots.length) {
        try {
          await deletePaymentScreenshots(proofScreenshots)
        } catch (cleanupError) {
          console.warn('[repayment/proof/cleanup]', cleanupError)
        }
      }
      throw error
    }
  }

  async function saveLenderPayment(entry: LedgerEntry, submission: RepaymentSubmissionDraft) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser || !currentUser) throw new Error('Sign in again before recording payment.')
    const { proofFiles, ...draft } = submission
    let proofScreenshots: PaymentScreenshot[] = []
    try {
      const authenticatedPhone = await getAuthenticatedPhone(firebaseUser, true)
      if (authenticatedPhone !== toE164(entry.lender.phone) || entry.createdBy !== firebaseUser.uid) {
        throw new Error('Only lender who created this due can record payment.')
      }
      if (proofFiles.length) {
        proofScreenshots = await uploadPaymentScreenshots(entry.id, firebaseUser.uid, proofFiles)
      }
      await recordLenderPayment(entry, firebaseUser.uid, currentUser, { ...draft, proofScreenshots })
      setToast(draft.amount === entryRemainingAmount(entry)
        ? 'Payment recorded. Due marked paid.'
        : 'Partial payment recorded. Balance updated.')
    } catch (error) {
      if (proofScreenshots.length) {
        try {
          await deletePaymentScreenshots(proofScreenshots)
        } catch (cleanupError) {
          console.warn('[lender-payment/proof/cleanup]', cleanupError)
        }
      }
      throw error
    }
  }

  async function saveBulkLenderPayment(submission: BulkPaymentSubmission) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser || !currentUser) throw new Error('Sign in again before recording payment.')
    const uploaded: PaymentScreenshot[] = []
    try {
      const authenticatedPhone = await getAuthenticatedPhone(firebaseUser, true)
      if (submission.allocations.some(({ entry }) => (
        authenticatedPhone !== toE164(entry.lender.phone) || entry.createdBy !== firebaseUser.uid
      ))) {
        throw new Error('Only lender who created these dues can record payment.')
      }
      // Storage access is scoped per due, so the one screenshot is stored once
      // under every due it pays for.
      const allocations = []
      for (const allocation of submission.allocations) {
        const proofScreenshots = submission.proofFile
          ? await uploadPaymentScreenshots(allocation.entry.id, firebaseUser.uid, [submission.proofFile])
          : []
        uploaded.push(...proofScreenshots)
        allocations.push({ ...allocation, proofScreenshots })
      }
      await recordLenderPayments(allocations, firebaseUser.uid, currentUser, submission)
      const cleared = allocations.filter(({ entry, amount }) => amount >= entryRemainingAmount(entry)).length
      setToast(cleared === allocations.length
        ? `${money.format(submission.totalAmount)} recorded. ${cleared} ${cleared === 1 ? 'due' : 'dues'} marked paid.`
        : `${money.format(submission.totalAmount)} recorded. ${cleared} marked paid, 1 partly paid.`)
    } catch (error) {
      if (uploaded.length) {
        try {
          await deletePaymentScreenshots(uploaded)
        } catch (cleanupError) {
          console.warn('[bulk-payment/proof/cleanup]', cleanupError)
        }
      }
      throw error
    }
  }

  async function resolveRepayment(request: RepaymentRequest, decision: 'accepted' | 'rejected') {
    try {
      const firebaseUser = auth?.currentUser
      if (!firebaseUser || !currentUser) throw new Error('Sign in required')
      setResolvingRepaymentId(request.id)
      await resolveRepaymentRequest(request, decision, firebaseUser.uid, currentUser)
      setToast(decision === 'accepted'
        ? 'Payment accepted. Remaining balance updated.'
        : 'Payment rejected. Due balance unchanged.')
    } catch (error) {
      setToast(actionableFirebaseError(error, 'Could not review payment. Refresh and retry.'))
    } finally {
      setResolvingRepaymentId(null)
    }
  }

  async function resolveReview(
    review: LedgerReview,
    entry: LedgerEntry,
    decision: 'approved' | 'rejected',
  ) {
    try {
      setResolvingReviewId(entry.id)
      if (!auth?.currentUser) throw new Error('Sign in required')
      await resolveReviewRequest(review, entry, decision, auth.currentUser.uid)
      setToast(decision === 'approved'
        ? review.kind === 'paid' ? 'Payment confirmed and marked as paid.' : 'Correction approved and ledger updated.'
        : review.kind === 'paid' ? 'Payment claim rejected.' : 'Correction rejected without changing the due.')
    } catch {
      setToast('Could not resolve this review request. Please try again.')
    } finally {
      setResolvingReviewId(null)
    }
  }

  function openFirstIncomingReview() {
    const entry = incomingReviewEntries[0]
      ?? entries.find((candidate) => candidate.id === incomingRepayments[0]?.dueId)
    if (!entry) return
    setView('ledger')
    setDirection('receivable')
    setSelectedPhone(normalizePhone(entry.borrower.phone))
  }

  async function addManualContact(person: Person) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser) throw new Error('Sign in required')
    const phone = normalizePhone(person.phone)
    if (phone === userPhone) throw new Error('You cannot add your own number.')

    const savedContact: SavedContact = { ...person, phone: toE164(phone), source: 'manual' }
    await saveContact(firebaseUser.uid, savedContact, 'manual')
    setContacts((current) => [savedContact, ...current.filter((item) => normalizePhone(item.phone) !== phone)])
    setDirection('receivable')
    setToast(`${savedContact.name} added. Add first due inside their ledger.`)
    window.setTimeout(() => setSelectedPhone(phone), 260)
  }

  async function importDeviceContacts() {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser) throw new Error('Sign in required')

    const picked = (await pickDeviceContacts()).filter((person) => normalizePhone(person.phone) !== userPhone)
    if (!picked.length) throw new Error('No valid 10-digit mobile numbers selected.')
    await saveContacts(firebaseUser.uid, picked, 'device')
    const imported = picked.map((person) => ({ ...person, source: 'device' as const }))
    setContacts((current) => {
      const merged = new Map(current.map((contact) => [normalizePhone(contact.phone), contact]))
      imported.forEach((contact) => merged.set(normalizePhone(contact.phone), contact))
      return [...merged.values()]
    })
    setShowAddPerson(false)
    if (imported.length === 1) setSelectedPhone(normalizePhone(imported[0].phone))
    setDirection('receivable')
    setToast(`${imported.length} ${imported.length === 1 ? 'contact' : 'contacts'} added.`)
  }

  function chooseContacts() {
    setShowAddPerson(true)
  }

  function startAddDue(person: Person) {
    setSelectedPhone(normalizePhone(person.phone))
    setAddDuePerson(person)
  }

  async function saveRequiredProfileName(name: string) {
    const firebaseUser = auth?.currentUser
    if (!firebaseUser || !currentUser) {
      throw new Error('Your session expired. Sign in again.')
    }

    const cleanName = name.trim()
    if (!hasProfileName(cleanName)) throw new Error('Enter your name to continue.')

    const nextUser = { ...currentUser, name: cleanName }
    await saveUserProfile(firebaseUser.uid, nextUser)
      setEntries((current) => current.map((entry) => ({
      ...entry,
      lender: normalizePhone(entry.lender.phone) === normalizePhone(nextUser.phone)
        ? { ...entry.lender, name: cleanName }
        : entry.lender,
      borrower: normalizePhone(entry.borrower.phone) === normalizePhone(nextUser.phone)
        ? { ...entry.borrower, name: cleanName }
        : entry.borrower,
    })))
    setCurrentUser(nextUser)
    void syncParticipantName(entries, firebaseUser.uid, nextUser.phone, cleanName).catch(() => {
      setToast('Name saved. Some older dues could not update your display name.')
    })
  }

  const requiresProfileName = !hasProfileName(currentUser.name)

  return (
    <div inert={requiresProfileName} className={`app-shell ${view === 'ledger' ? 'ledger-view-shell' : ''}`}>
      {requiresProfileName
        ? createPortal(<RequiredNameModal onSave={saveRequiredProfileName} />, document.body)
        : null}
      <aside className="sidebar">
        <a className="brand rail-brand" href="/dues" aria-label="TallyBack home" onClick={(event) => { event.preventDefault(); setView('ledger') }}>
          <BrandMark />
        </a>
        <nav className="side-nav" aria-label="Primary navigation">
          {([
            ['ledger', 'Dues', ReceiptText],
            ...(SPLITS_ENABLED ? [['splits', 'Splits', Split] as const] : []),
            ['activity', 'Activity', History],
          ] as const).map(([target, label, Icon]) => (
            <button key={target} type="button" className={view === target ? 'active' : ''} aria-current={view === target ? 'page' : undefined} onClick={() => setView(target)}>
              <span className="nav-indicator"><Icon size={21} aria-hidden="true" /></span><span>{label}</span>
            </button>
          ))}
        </nav>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div className="page-title">
            <span className="topbar-brand-mark"><BrandMark /></span>
            <h1>{view === 'ledger' ? 'Dues' : view === 'splits' ? 'Splits' : 'Activity'}</h1>
          </div>
          <div className="topbar-actions">
            <button
              className={`icon-button notification-button ${incomingReviewEntries.length + incomingRepayments.length ? 'has-notifications' : ''}`}
              aria-label={incomingReviewEntries.length + incomingRepayments.length ? `Open ${incomingReviewEntries.length + incomingRepayments.length} pending ${incomingReviewEntries.length + incomingRepayments.length === 1 ? 'request' : 'requests'}` : 'No pending requests'}
              onClick={openFirstIncomingReview}
              disabled={!incomingReviewEntries.length && !incomingRepayments.length}
            >
              <Bell size={19} />
              {incomingReviewEntries.length + incomingRepayments.length ? (
                <span aria-hidden="true">{incomingReviewEntries.length + incomingRepayments.length > 9 ? '9+' : incomingReviewEntries.length + incomingRepayments.length}</span>
              ) : null}
            </button>
            <div className="profile-wrap" ref={profileMenuRef}>
              <button
                className="profile-button"
                onClick={() => setProfileOpen((open) => !open)}
                aria-label={`Open profile menu for ${currentUser.name}`}
                aria-expanded={profileOpen}
              >
                <Avatar person={currentUser} size="sm" />
                <span>{currentUser.name}</span>
                <ChevronDown size={15} />
              </button>
              {profileOpen && (
                <div className="profile-menu">
                  <div><strong>{currentUser.name}</strong><span>{formatPhone(currentUser.phone)}</span></div>
                  <button onClick={() => { setProfileOpen(false); setUpiIdModalOpen(true) }} disabled={myUpiId === undefined}>
                    <Smartphone size={16} />
                    <span className="profile-upi-label">{myUpiId ? <>UPI ID <small>{myUpiId}</small></> : 'Add UPI ID'}</span>
                  </button>
                  <button type="button" aria-haspopup="dialog" onClick={() => {
                    setProfileOpen(false)
                    setGmailOpen(true)
                  }}>
                    <Mail size={16} aria-hidden="true" />
                    {gmailConnections.length ? 'Manage Gmail' : 'Connect Gmail'}
                  </button>
                  <button onClick={logout} disabled={signingOutAll}><LogOut size={16} /> Sign out</button>
                  <button onClick={logoutAllDevices} disabled={signingOutAll}>
                    {signingOutAll ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />}
                    {signingOutAll ? 'Signing out all devices…' : 'Sign out of all devices'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="workspace">
          <section className="ledger-column">
            <section hidden={view !== 'ledger'} className="people-workspace">
                <div className="balance-overview" aria-label="Outstanding balances">
                  <div className="balance-tile receive">
                    <span className="switch-icon"><ArrowDownLeft size={23} aria-hidden="true" /></span>
                    <span>To receive</span>
                    <strong>{ledgerLoading ? <SkeletonBar width={110} height={29} /> : ledgerError ? 'Unavailable' : money.format(ledgerTotals.receivable)}</strong>
                  </div>
                  <div className="balance-tile pay">
                    <span className="switch-icon"><ArrowUpRight size={23} aria-hidden="true" /></span>
                    <span>To pay</span>
                    <strong>{ledgerLoading ? <SkeletonBar width={110} height={29} /> : ledgerError ? 'Unavailable' : money.format(ledgerTotals.payable)}</strong>
                  </div>
                </div>
                {gmailConnections.length > 0 && !ledgerLoading && !ledgerError && !requiresProfileName && (
                  <Suspense fallback={null}>
                    <GmailPanel connections={gmailConnections} end={endGmail} uid={uid} owner={currentUser} entries={entries} contacts={contacts}
                      payments={repaymentRequests} onSave={saveMailPayment} />
                  </Suspense>
                )}
                {view === 'ledger' && <>
                <div className="people-toolbar">
                  <div className="people-toolbar-heading">
                    <h2>People</h2>
                    {direction === 'receivable' ? (
                      <button className="primary-button add-person-inline" type="button" onClick={chooseContacts}><Plus size={19} aria-hidden="true" /> Add person</button>
                    ) : null}
                  </div>
                  <div className="people-toolbar-actions">
                    <div className="segmented-toggle" role="group" aria-label="Ledger direction">
                      <button type="button" aria-pressed={direction === 'receivable'} onClick={() => setDirection('receivable')}>To receive</button>
                      <button type="button" aria-pressed={direction === 'payable'} onClick={() => setDirection('payable')}>To pay</button>
                    </div>
                    <label className="people-search">
                      <Search size={17} />
                      <input type="search" aria-label="Search people" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search name or number" />
                    </label>

                  </div>
                </div>

                <div className="contact-ledger-grid" ref={ledgerGridRef}>
                  {pullDistance > 0 || pullRefreshing ? (
                    <div
                      className={`pull-refresh-indicator${pullRefreshing ? ' refreshing' : ''}`}
                      style={{
                        '--pull-distance': `${pullDistance}px`,
                        opacity: Math.min(pullDistance / 22, 1),
                      } as CSSProperties}
                      aria-live={pullRefreshing ? 'polite' : 'off'}
                    >
                      <span>
                        <LoaderCircle size={16} />
                        {pullRefreshing ? 'Refreshing…' : pullDistance >= 52 ? 'Release to refresh' : 'Pull to refresh'}
                      </span>
                    </div>
                  ) : null}
                  {ledgerLoading ? <SkeletonList variant="person" label="Syncing people and dues" /> : null}
                  {!ledgerLoading && !ledgerError && summaries.map((summary) => {
                    return (
                      <article className="contact-ledger-card" key={summary.person.phone}>
                        <button className="contact-ledger-main" type="button" onClick={() => setSelectedPhone(normalizePhone(summary.person.phone))}>
                          <Avatar person={summary.person} />
                          <span className="contact-ledger-copy">
                            <strong>{summary.person.name}</strong>
                            <small>{formatPhone(summary.person.phone)}</small>
                          </span>
                          <span className="contact-ledger-amount">
                            <strong className={direction === 'payable' ? 'amount-negative' : ''}>{summary.openCount ? money.format(summary.total) : 'No open dues'}</strong>
                            <small className={summary.pendingCount ? 'has-pending' : ''}>
                              {summary.openCount ? `${summary.openCount} open` : ''}
                              {summary.pendingCount
                                ? ` · ${summary.pendingCount} ${direction === 'receivable' ? 'to review' : 'awaiting approval'}`
                                : ''}
                            </small>
                          </span>
                        </button>
                      </article>
                    )
                  })}
                  {ledgerError && <div className="people-empty-state" role="alert"><AlertTriangle size={25} /><strong>Could not sync your dues</strong><button className="secondary-button" onClick={() => window.location.reload()}>Try again</button></div>}
                  {!ledgerLoading && !ledgerError && summaries.length === 0 ? (
                    <div className={`people-empty-state ${!search && direction === 'receivable' ? 'compact' : ''}`}>
                      {search || direction === 'payable' ? <span><Contact size={25} /></span> : null}
                      {search ? (
                        <>
                          <h3>No matching person</h3>
                          <p>Search another name or mobile number.</p>
                        </>
                      ) : direction === 'payable' ? (
                        <>
                          <h3>Nothing to pay back</h3>
                          <p>If you owe anyone, it will appear here.</p>
                        </>
                      ) : null}
                      {!search && direction === 'receivable' ? (
                        <><span className="empty-icon"><Contact size={24} /></span><h3>No people yet</h3><p>Add a person by their mobile number to create a shared due.</p></>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                </>}
            </section>
            {view === 'ledger' ? null : view === 'activity' ? (
              <section className="activity-view">
                <div className="activity-tabs segmented-toggle" role="group" aria-label="Activity direction">
                  <button type="button" aria-pressed={direction === 'receivable'} onClick={() => setDirection('receivable')}>To receive</button>
                  <button type="button" aria-pressed={direction === 'payable'} onClick={() => setDirection('payable')}>To pay</button>
                </div>
                <div className="activity-list">
                  {activityError && <div className="sync-error" role="alert">Some activity could not sync. <button className="secondary-button" onClick={() => window.location.reload()}>Try again</button></div>}
                  {activityLoading ? <SkeletonList variant="activity" label="Loading activity" /> : null}
                  {!activityLoading && !activityItems.length ? (
                    <div className="activity-empty-state">
                      <History size={22} />
                      <strong>No activity yet</strong>
                      <span>{direction === 'receivable' ? 'New dues and incoming payments appear here.' : 'Payments and review updates appear here.'}</span>
                    </div>
                  ) : null}
                  {!activityLoading && activityItems.map((item) => {
                    if (item.kind === 'activity') {
                      const { activity } = item
                      const entry = entries.find((candidate) => candidate.id === activity.dueId)
                      const person = direction === 'receivable' ? activity.borrower : activity.lender
                      const titles: Record<LedgerActivity['type'], string> = {
                        due_created: 'Due created',
                        due_edited: 'Due edited',
                        repayment_submitted: 'Repayment submitted',
                        repayment_accepted: 'Repayment accepted',
                        repayment_rejected: 'Repayment rejected',
                        payment_recorded: 'Payment recorded',
                        mistake_reported: 'Mistake reported',
                        correction_accepted: 'Correction accepted',
                        correction_rejected: 'Correction rejected',
                        due_marked_paid: 'Due marked paid',
                      }
                      const rejected = activity.type === 'repayment_rejected' || activity.type === 'correction_rejected'
                      const pending = activity.type === 'repayment_submitted' || activity.type === 'mistake_reported'
                      const completed = activity.type === 'repayment_accepted' || activity.type === 'payment_recorded' || activity.type === 'correction_accepted' || activity.type === 'due_marked_paid'
                      const StateIcon = rejected ? X : pending ? Flag : completed ? Check : activity.type === 'due_edited' ? Pencil : ReceiptText
                      const eventTime = timestampMillis(activity.occurredAt)
                      return (
                        <article className="activity-row" key={item.id}>
                          <span className={`activity-state activity-event ${activity.status}`}><StateIcon size={17} /></span>
                          <div>
                            <h3>{titles[activity.type]}</h3>
                            <p>
                              {activity.actorName} · {person.name} · {entry?.occasion ?? 'Due'} · {eventTime ? dateTime.format(new Date(eventTime)) : shortDate.format(new Date(`${activity.eventDate}T00:00:00`))}
                            </p>
                          </div>
                          <div className="activity-amount">
                            <strong>{money.format(activity.amount)}</strong>
                            <span className={activity.status}>{activity.status.replace('_', ' ')}</span>
                          </div>
                        </article>
                      )
                    }

                    if (item.kind === 'entry') {
                      const { entry } = item
                      const entryPerson = direction === 'receivable' ? entry.borrower : entry.lender
                      const person = contactsByPhone.get(normalizePhone(entryPerson.phone)) ?? entryPerson
                      const Icon = methodIcons[entry.method]
                      const status = canonicalEntryStatus(entry)
                      return (
                        <article className="activity-row" key={item.id}>
                          <span className={`activity-state ${status}`}>
                            {status === 'paid' ? <Check size={17} /> : <Icon size={17} />}
                          </span>
                          <div>
                            <h3>Due created</h3>
                            <p>{entry.lender.name} · {person.name} · {entry.occasion} · {shortDate.format(new Date(`${entry.date}T00:00:00`))}</p>
                          </div>
                          <div className="activity-amount">
                            <strong>{money.format(entryOriginalAmount(entry))}</strong>
                            <span className={pendingReviews.has(entry.id) ? 'review' : status}>
                              {pendingReviews.has(entry.id) ? 'Review pending' : status.replace('_', ' ')}
                            </span>
                          </div>
                        </article>
                      )
                    }

                    if ('repayment' in item) {
                      const { repayment } = item
                      const isResolution = item.kind === 'repayment-resolution'
                      const accepted = repayment.status === 'accepted'
                      const lenderRecorded = repayment.recordedBy === 'lender'
                      const entry = entries.find((candidate) => candidate.id === repayment.dueId)
                      const person = direction === 'receivable' ? entry?.borrower : entry?.lender
                      return (
                        <article className="activity-row review-activity-row" key={item.id}>
                          <span className={`activity-state review-event ${isResolution ? repayment.status : 'review'}`}>
                            {isResolution ? accepted ? <Check size={17} /> : <X size={17} /> : <ArrowUpRight size={17} />}
                          </span>
                          <div>
                            <h3>{isResolution ? accepted ? lenderRecorded ? 'Payment recorded' : 'Repayment accepted' : 'Repayment rejected' : 'Repayment submitted'}</h3>
                            <p>{isResolution ? entry?.lender.name ?? 'Lender' : repayment.payerName} · {person?.name ?? 'Participant'} · {entry?.occasion ?? 'Due'} · {shortDate.format(new Date(`${repayment.paidAt}T00:00:00`))}</p>
                          </div>
                          <div className="activity-amount">
                            <strong>{money.format(repayment.amount)}</strong>
                            <span className={isResolution ? repayment.status : 'review'}>{isResolution ? accepted ? lenderRecorded ? 'Recorded' : 'Accepted' : 'Rejected' : 'Pending'}</span>
                          </div>
                        </article>
                      )
                    }

                    const { review } = item
                    const isResolution = item.kind === 'review-resolution'
                    const approved = review.status === 'approved'
                    const eventTitle = isResolution
                      ? review.kind === 'paid'
                        ? approved ? 'Payment marked as paid' : 'Payment claim rejected'
                        : approved ? 'Correction accepted' : 'Correction rejected'
                      : review.kind === 'paid' ? 'Payer screenshot submitted' : 'Mistake reported'
                    const eventState = isResolution ? review.status : 'review'
                    return (
                      <article className="activity-row review-activity-row" key={item.id}>
                        <span className={`activity-state review-event ${eventState}`}>
                          {isResolution ? approved ? <Check size={17} /> : <X size={17} /> : <Flag size={17} />}
                        </span>
                        <div>
                          <h3>{eventTitle}</h3>
                          <p>{review.borrower.name} · {review.originalOccasion} · {shortDate.format(new Date(`${review.originalDate}T00:00:00`))}</p>
                        </div>
                        <div className="activity-amount">
                          <strong>{money.format(review.kind === 'amount' ? review.proposedAmount : review.originalAmount)}</strong>
                          <span className={eventState}>{isResolution ? approved ? 'Accepted' : 'Rejected' : 'Requested'}</span>
                        </div>
                      </article>
                    )
                  })}
                </div>
              </section>
            ) : (
              <Suspense fallback={<SkeletonList variant="split" count={3} label="Opening splits" />}>
                <SplitWorkspace currentUser={currentUser} onNotice={setToast} />
              </Suspense>
            )}
          </section>

        </div>
      </main>



      {showAddPerson ? <AddPersonModal onClose={() => setShowAddPerson(false)} onSave={addManualContact} onImport={importDeviceContacts} contactPickerAvailable={contactPickerAvailable} /> : null}
      {selectedSummary && <PersonDrawer
        summary={selectedSummary}
        direction={direction}
        pendingReviews={pendingReviews}
        repaymentRequests={repaymentsByDue}
        reviewHistory={reviewRecordsByDue}
        resolvingReviewId={resolvingReviewId}
        resolvingRepaymentId={resolvingRepaymentId}
        onClose={() => setSelectedPhone(null)}
        onAddDue={startAddDue}
        onEditDue={setEditEntryTarget}
        onDeleteContact={setDeleteContactTarget}
        onDeleteDue={setDeleteEntryTarget}
        onOpenSplit={(entry) => {
          if (!SPLITS_ENABLED) return
          setSelectedPhone(null)
          setView('splits', getSplitLedgerReference(entry.id)?.splitId)
        }}
        onRequestReview={setReviewIntent}
        onResolveReview={resolveReview}
        onRecordPayment={(entry) => setRepaymentIntent({
          entry,
          mode: direction === 'receivable' ? 'record' : 'request',
        })}
        onRecordBulkPayment={() => setBulkPaymentOpen(true)}
        onResolveRepayment={resolveRepayment}
      />}
      {addDuePerson ? <AddEntryModal currentUser={currentUser} contact={addDuePerson} onClose={() => setAddDuePerson(null)} onSave={saveEntry} /> : null}
      {editEntryTarget ? <AddEntryModal currentUser={currentUser} contact={editEntryTarget.borrower} entry={editEntryTarget} onClose={() => setEditEntryTarget(null)} onSave={updateEntry} /> : null}
      {reviewIntent ? <ReviewRequestModal
        entry={reviewIntent}
        onClose={() => setReviewIntent(null)}
        onSend={(draft) => sendReviewRequest(reviewIntent, draft)}
      /> : null}
      {repaymentIntent ? <RepaymentModal
        entry={repaymentIntent.entry}
        mode={repaymentIntent.mode}
        payeeUpiId={repaymentPayeeUpi?.phone === repaymentIntent.entry.lender.phone ? repaymentPayeeUpi.upiId : undefined}
        onClose={() => setRepaymentIntent(null)}
        onSend={(draft) => repaymentIntent.mode === 'record'
          ? saveLenderPayment(repaymentIntent.entry, draft)
          : sendRepayment(repaymentIntent.entry, draft)}
      /> : null}
      {bulkPaymentOpen && selectedSummary ? <BulkPaymentModal
        person={selectedSummary.person}
        dues={sortLedgerEntriesOldestFirst(selectedSummary.entries.filter((entry) => (
          !isPaidEntry(entry)
          && !pendingReviews.has(entry.id)
          && !(repaymentsByDue.get(entry.id) ?? []).some((request) => request.status === 'pending')
        )))}
        onClose={() => setBulkPaymentOpen(false)}
        onSave={saveBulkLenderPayment}
      /> : null}
      {gmailOpen && <GmailDialog uid={uid} connections={gmailConnections} onChange={setGmailConnections} onClose={() => {
        setGmailOpen(false)
        requestAnimationFrame(() => profileMenuRef.current?.querySelector('button')?.focus())
      }} />}
      {upiIdModalOpen && myUpiId !== undefined ? <UpiIdModal
        currentUpiId={myUpiId}
        onClose={() => setUpiIdModalOpen(false)}
        onSave={async (upiId) => {
          await saveUpiId(currentUser.phone, upiId)
          setMyUpiId(upiId)
          setToast(upiId ? 'UPI ID saved.' : 'UPI ID removed.')
        }}
      /> : null}
      {deleteEntryTarget ? <DeleteDueModal entry={deleteEntryTarget} onClose={() => setDeleteEntryTarget(null)} onDelete={deleteDue} /> : null}
      {deleteContactTarget ? <DeleteContactModal person={deleteContactTarget} onClose={() => setDeleteContactTarget(null)} onDelete={deleteContact} /> : null}
      {toast && <div className="toast" role="status"><CheckCircle2 size={18} /> {toast}</div>}
    </div>
  )
}

function SignedInApp() {
  const [session, setSession] = useState<{ uid: string; profile: Person } | null>(null)
  const [loading, setLoading] = useState(isFirebaseConfigured)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!auth) return
    const firebaseAuth = auth
    let version = 0
    const unsubscribe = onAuthStateChanged(firebaseAuth, async (user) => {
      const current = ++version
      function isCurrent() {
        return version === current && firebaseAuth.currentUser === user
      }
      setSession(null)
      setError('')
      setLoading(Boolean(user))
      if (!user) return
      try {
        let phone = await getAuthenticatedPhone(user)
        if (!phone) {
          await ensureTruecallerLedgerClaim(user)
          phone = await getAuthenticatedPhone(user)
        }
        if (!phone) throw new Error('Missing verified phone')
        const profile = await getUserProfile(user.uid)
        if (!isCurrent()) return
        const name = profile && parseIndianMobileNumber(profile.phone) === parseIndianMobileNumber(phone)
          ? profile.name
          : user.displayName ?? ''
        setSession({ uid: user.uid, profile: { name, phone } })
      } catch (profileError) {
        if (!isCurrent()) return
        console.error('[auth/profile]', firebaseErrorDetails(profileError).code)
        setError('Could not open your account. Try again or sign in with your mobile number again.')
      } finally {
        if (isCurrent()) setLoading(false)
      }
    })
    return () => { version += 1; unsubscribe() }
  }, [attempt])

  if (loading) {
    return <main className="split-public-state" role="status"><LoaderCircle className="spin" size={25} /> Opening TallyBack…</main>
  }
  if (error) {
    return (
      <main className="split-public-state">
        <BrandMark />
        <h1>Account unavailable</h1>
        <p role="alert">{error}</p>
        <button className="primary-button" onClick={() => setAttempt((previous) => previous + 1)}>Try again</button>
        <button className="secondary-button" onClick={() => { if (auth) void signOutOfFirebase(auth) }}>Sign out</button>
      </main>
    )
  }
  if (!session) return <LoginScreen />
  return <TallyBackApp key={`${session.uid}:${session.profile.phone}`} profile={session.profile} uid={session.uid} />
}

function App() {
  if (/^\/privacy\/?$/.test(window.location.pathname)) return <Privacy />
  const match = window.location.pathname.match(/^\/split\/([a-z0-9-]+)\/?$/i)
  if (match) return (
    <Suspense fallback={<main className="split-public-state"><LoaderCircle className="spin" size={25} /><strong>Opening shared expense…</strong></main>}>
      <SplitPublicPage splitId={match[1]} />
    </Suspense>
  )
  return <SignedInApp />
}

export default App
