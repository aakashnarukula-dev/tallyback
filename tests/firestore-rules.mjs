import { readFile } from 'node:fs/promises'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  or,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore'
import {
  deleteObject,
  getMetadata,
  ref as storageRef,
  uploadString,
} from 'firebase/storage'

const projectId = 'demo-tallyback'
const lenderUid = 'lender-9177216132'
const borrowerUid = 'borrower-9154195668'
const lenderPhone = '+919177216132'
const borrowerPhone = '+919154195668'
const strangerPhone = '+919999999999'
const offlineBorrowerPhone = '+919154195669'
const dueId = 'partial-payment-due'
const lenderDirectDueId = 'lender-direct-due'
const decimalDueId = 'decimal-payment-due'

const lender = { name: 'Aakash', phone: lenderPhone }
const borrower = { name: 'Borrower', phone: borrowerPhone }
const offlineBorrower = { name: 'Offline friend', phone: offlineBorrowerPhone }

const screenshot = (requestId, name = 'proof.png') => ({
  path: `ledgerEntries/${dueId}/${borrowerUid}/${requestId}-${name}`,
  name,
  contentType: 'image/png',
  size: 2048,
})

const repayment = (requestId, amount) => ({
  dueId,
  lenderId: lenderUid,
  lenderPhone,
  borrowerId: borrowerUid,
  borrowerPhone,
  participantPhones: [lenderPhone, borrowerPhone],
  payerName: borrower.name,
  amount,
  method: 'UPI',
  paidAt: '2026-09-21',
  proofScreenshots: [screenshot(requestId)],
  note: 'Paid offline',
  status: 'pending',
  createdAt: serverTimestamp(),
})

const activity = (type, actorUid, actorPhone, actorName, status, amount = 1000) => ({
  dueId,
  sourceId: `${type}-source`,
  type,
  actorUid,
  actorPhone,
  actorName,
  lender,
  borrower,
  lenderPhone,
  borrowerPhone,
  participantPhones: [lenderPhone, borrowerPhone],
  amount,
  eventDate: '2026-09-21',
  method: 'UPI',
  note: '',
  status,
  occurredAt: serverTimestamp(),
})

const testEnvironment = await initializeTestEnvironment({
  projectId,
  firestore: {
    rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8'),
  },
  storage: {
    rules: await readFile(new URL('../storage.rules', import.meta.url), 'utf8'),
  },
})

try {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const database = context.firestore()
    await setDoc(doc(database, 'users', lenderUid), {
      name: lender.name,
      phone: lenderPhone,
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'users', borrowerUid), {
      name: borrower.name,
      phone: borrowerPhone,
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'ledgerEntries', dueId), {
      lender,
      borrower,
      lenderPhone,
      borrowerPhone,
      participantPhones: [lenderPhone, borrowerPhone],
      amount: 1000,
      originalAmount: 1000,
      paidAmount: 0,
      remainingAmount: 1000,
      occasion: 'Shared booking',
      method: 'UPI',
      date: '2026-09-20',
      status: 'open',
      createdBy: lenderUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'ledgerEntries', 'rejection-due'), {
      lender,
      borrower,
      lenderPhone,
      borrowerPhone,
      participantPhones: [lenderPhone, borrowerPhone],
      amount: 200,
      originalAmount: 200,
      paidAmount: 0,
      remainingAmount: 200,
      occasion: 'Rejected repayment',
      method: 'UPI',
      date: '2026-09-20',
      status: 'open',
      createdBy: lenderUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'ledgerEntries', 'already-paid-review-due'), {
      lender,
      borrower,
      lenderPhone,
      borrowerPhone,
      participantPhones: [lenderPhone, borrowerPhone],
      amount: 500,
      originalAmount: 500,
      paidAmount: 0,
      remainingAmount: 500,
      occasion: 'Already paid review',
      method: 'UPI',
      date: '2026-09-20',
      status: 'open',
      createdBy: lenderUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'ledgerEntries', lenderDirectDueId), {
      lender,
      borrower: offlineBorrower,
      lenderPhone,
      borrowerPhone: offlineBorrowerPhone,
      participantPhones: [lenderPhone, offlineBorrowerPhone],
      amount: 1000,
      originalAmount: 1000,
      paidAmount: 0,
      remainingAmount: 1000,
      occasion: 'Offline repayment',
      method: 'Cash',
      date: '2026-09-21',
      status: 'open',
      createdBy: lenderUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await setDoc(doc(database, 'ledgerEntries', decimalDueId), {
      lender,
      borrower: offlineBorrower,
      lenderPhone,
      borrowerPhone: offlineBorrowerPhone,
      participantPhones: [lenderPhone, offlineBorrowerPhone],
      amount: 0.3,
      originalAmount: 0.3,
      paidAmount: 0.1,
      remainingAmount: 0.2,
      occasion: 'Decimal repayment',
      method: 'Cash',
      date: '2026-09-21',
      status: 'partially_paid',
      createdBy: lenderUid,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })

  const lenderDatabase = testEnvironment
    .authenticatedContext(lenderUid, { phone_number: lenderPhone })
    .firestore()
  const borrowerDatabase = testEnvironment
    .authenticatedContext(borrowerUid, { phone_number: borrowerPhone })
    .firestore()
  const strangerDatabase = testEnvironment
    .authenticatedContext('stranger', { phone_number: strangerPhone })
    .firestore()
  const offlineBorrowerDatabase = testEnvironment
    .authenticatedContext('offline-friend-after-signup', { phone_number: offlineBorrowerPhone })
    .firestore()

  const lenderUpiRef = (database) => doc(database, 'upiProfiles', lenderPhone)
  await assertFails(getDoc(lenderUpiRef(testEnvironment.unauthenticatedContext().firestore())))
  await assertSucceeds(setDoc(lenderUpiRef(lenderDatabase), {
    upiId: 'aakash@okhdfcbank',
    phone: lenderPhone,
    updatedAt: serverTimestamp(),
  }))
  await assertSucceeds(getDoc(lenderUpiRef(borrowerDatabase)))
  await assertFails(getDocs(collection(borrowerDatabase, 'upiProfiles')))
  await assertFails(setDoc(lenderUpiRef(borrowerDatabase), {
    upiId: 'borrower@ybl',
    phone: lenderPhone,
    updatedAt: serverTimestamp(),
  }))
  await assertFails(setDoc(lenderUpiRef(borrowerDatabase), {
    upiId: 'borrower@ybl',
    phone: borrowerPhone,
    updatedAt: serverTimestamp(),
  }))
  await assertFails(deleteDoc(lenderUpiRef(borrowerDatabase)))
  await assertFails(setDoc(lenderUpiRef(lenderDatabase), {
    upiId: 'not-a-upi-id',
    phone: lenderPhone,
    updatedAt: serverTimestamp(),
  }))
  await assertFails(setDoc(lenderUpiRef(lenderDatabase), {
    upiId: 'aakash@okhdfcbank',
    phone: lenderPhone,
    updatedAt: serverTimestamp(),
    extra: true,
  }))
  await assertSucceeds(setDoc(doc(borrowerDatabase, 'upiProfiles', borrowerPhone), {
    upiId: 'borrower@ybl',
    phone: borrowerPhone,
    updatedAt: serverTimestamp(),
  }))
  await assertSucceeds(deleteDoc(doc(borrowerDatabase, 'upiProfiles', borrowerPhone)))

  await assertSucceeds(updateDoc(doc(lenderDatabase, 'users', lenderUid), {
    name: 'Aakash Updated',
    updatedAt: serverTimestamp(),
  }))
  await assertFails(updateDoc(doc(lenderDatabase, 'users', lenderUid), {
    name: 'TallyBack member',
    updatedAt: serverTimestamp(),
  }))

  const newDueId = 'canonical-new-due'
  const createDue = writeBatch(lenderDatabase)
  createDue.set(doc(lenderDatabase, 'ledgerEntries', newDueId), {
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 350,
    originalAmount: 350,
    paidAmount: 0,
    remainingAmount: 350,
    occasion: 'New due',
    method: 'UPI',
    date: '2026-09-21',
    status: 'open',
    historyStarted: false,
    createdBy: lenderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    screenshots: [{ ...screenshot('new-due'), path: `ledgerEntries/${newDueId}/${lenderUid}/proof.png` }],
  })
  createDue.set(doc(lenderDatabase, 'ledgerActivities', 'new-due-created'), {
    dueId: newDueId,
    sourceId: newDueId,
    type: 'due_created',
    actorUid: lenderUid,
    actorPhone: lenderPhone,
    actorName: 'Aakash Updated',
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 350,
    eventDate: '2026-09-21',
    method: 'UPI',
    note: '',
    status: 'open',
    occurredAt: serverTimestamp(),
  })
  // Even the owner cannot read or replace server-managed Gmail credentials.
  for (const client of [lenderDatabase, strangerDatabase]) {
    const path = collection(client, 'gmailPrivate', lenderUid, 'gmailInboxes')
    await assertFails(getDocs(path))
    await assertFails(getDoc(doc(path, 'fake')))
    await assertFails(setDoc(doc(path, 'fake'), {sealed:'fixture'}))
  }
  const marker = (db, uid = lenderUid, id = 'a') => doc(db, 'users', uid, 'mailDecisions', id.repeat(64))
  const decision = { outcome: 'added', createdAt: serverTimestamp() }
  createDue.set(marker(lenderDatabase), decision)
  await assertSucceeds(createDue.commit())
  await assertSucceeds(getDoc(marker(lenderDatabase)))
  await assertFails(getDoc(marker(borrowerDatabase)))
  await assertFails(getDocs(collection(strangerDatabase, 'users', lenderUid, 'mailDecisions')))
  await assertFails(setDoc(marker(borrowerDatabase), decision))
  await assertFails(setDoc(marker(lenderDatabase, lenderUid, 'b'), { ...decision, email: 'test' }))
  await assertFails(deleteDoc(marker(lenderDatabase)))
  const duplicate = writeBatch(lenderDatabase)
  duplicate.set(marker(lenderDatabase), decision)
  duplicate.set(marker(lenderDatabase, lenderUid, 'c'), decision)
  await assertFails(duplicate.commit())
  await assertSucceeds(setDoc(marker(lenderDatabase, lenderUid, 'c'), { ...decision, outcome: 'skipped' }))
  await assertSucceeds(deleteDoc(marker(lenderDatabase, lenderUid, 'c')))
  await assertSucceeds(setDoc(marker(borrowerDatabase, borrowerUid), decision))
  await assertFails(setDoc(doc(lenderDatabase, 'ledgerEntries', 'multi-screenshot-due'), {
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 100,
    originalAmount: 100,
    paidAmount: 0,
    remainingAmount: 100,
    occasion: 'Too many screenshots',
    method: 'UPI',
    date: '2026-09-21',
    status: 'open',
    historyStarted: false,
    createdBy: lenderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    screenshots: [
      { ...screenshot('due-image-1'), path: `ledgerEntries/multi-screenshot-due/${lenderUid}/proof-1.png` },
      { ...screenshot('due-image-2'), path: `ledgerEntries/multi-screenshot-due/${lenderUid}/proof-2.png` },
    ],
  }))
  const deletableDueId = 'deletable-open-due'
  await assertSucceeds(setDoc(doc(lenderDatabase, 'ledgerEntries', deletableDueId), {
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 25,
    originalAmount: 25,
    paidAmount: 0,
    remainingAmount: 25,
    occasion: 'Mistaken new due',
    method: 'Cash',
    date: '2026-09-21',
    status: 'open',
    historyStarted: false,
    createdBy: lenderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }))
  await assertSucceeds(deleteDoc(doc(lenderDatabase, 'ledgerEntries', deletableDueId)))
  const editDue = writeBatch(lenderDatabase)
  editDue.update(doc(lenderDatabase, 'ledgerEntries', newDueId), {
    amount: 400,
    originalAmount: 400,
    paidAmount: 0,
    remainingAmount: 400,
    occasion: 'Edited due',
    method: 'Bank transfer',
    date: '2026-09-22',
    status: 'open',
    updatedAt: serverTimestamp(),
  })
  editDue.set(doc(lenderDatabase, 'ledgerActivities', 'new-due-edited'), {
    dueId: newDueId,
    sourceId: newDueId,
    type: 'due_edited',
    actorUid: lenderUid,
    actorPhone: lenderPhone,
    actorName: 'Aakash Updated',
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 400,
    eventDate: '2026-09-22',
    method: 'Bank transfer',
    note: '',
    status: 'open',
    occurredAt: serverTimestamp(),
  })
  await assertSucceeds(editDue.commit())
  const markDuePaid = writeBatch(lenderDatabase)
  markDuePaid.update(doc(lenderDatabase, 'ledgerEntries', newDueId), {
    originalAmount: 400,
    paidAmount: 400,
    remainingAmount: 0,
    status: 'paid',
    settledAt: new Date().toISOString(),
    updatedAt: serverTimestamp(),
  })
  markDuePaid.set(doc(lenderDatabase, 'ledgerActivities', 'new-due-paid'), {
    dueId: newDueId,
    sourceId: newDueId,
    type: 'due_marked_paid',
    actorUid: lenderUid,
    actorPhone: lenderPhone,
    actorName: 'Aakash Updated',
    lender: { ...lender, name: 'Aakash Updated' },
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 400,
    eventDate: '2026-09-22',
    method: 'Bank transfer',
    note: '',
    status: 'paid',
    occurredAt: serverTimestamp(),
  })
  await assertSucceeds(markDuePaid.commit())
  await assertFails(deleteDoc(doc(lenderDatabase, 'ledgerEntries', newDueId)))

  const reviewId = 'already-paid-review'
  const reviewProof = {
    path: `ledgerEntries/already-paid-review-due/${borrowerUid}/already-paid.png`,
    name: 'already-paid.png',
    contentType: 'image/png',
    size: 2048,
  }
  const embeddedReview = {
    reviewId,
    requestedByUid: borrowerUid,
    requestedByPhone: borrowerPhone,
    kind: 'paid',
    proposedAmount: 0,
    proposedMethod: 'UPI',
    proposedOccasion: 'Already paid review',
    proposedDate: '2026-09-20',
    note: 'Paid in full',
    proofScreenshots: [reviewProof],
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }
  const submitReview = writeBatch(borrowerDatabase)
  submitReview.update(doc(borrowerDatabase, 'ledgerEntries', 'already-paid-review-due'), {
    review: embeddedReview,
    historyStarted: true,
    updatedAt: serverTimestamp(),
  })
  submitReview.set(doc(borrowerDatabase, 'ledgerReviews', reviewId), {
    entryId: 'already-paid-review-due',
    entryCreatedBy: lenderUid,
    lender,
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    requestedByUid: borrowerUid,
    requestedByPhone: borrowerPhone,
    kind: 'paid',
    originalAmount: 500,
    originalMethod: 'UPI',
    originalOccasion: 'Already paid review',
    originalDate: '2026-09-20',
    proposedAmount: 0,
    proposedMethod: 'UPI',
    proposedOccasion: 'Already paid review',
    proposedDate: '2026-09-20',
    note: 'Paid in full',
    proofScreenshots: [reviewProof],
    status: 'pending',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  submitReview.set(doc(borrowerDatabase, 'ledgerActivities', 'already-paid-submitted'), {
    ...activity('repayment_submitted', borrowerUid, borrowerPhone, borrower.name, 'pending', 500),
    dueId: 'already-paid-review-due',
    sourceId: reviewId,
    lender,
    borrower,
    eventDate: '2026-09-20',
    note: 'Paid in full',
  })
  await assertSucceeds(submitReview.commit())

  const approveReview = writeBatch(lenderDatabase)
  approveReview.update(doc(lenderDatabase, 'ledgerEntries', 'already-paid-review-due'), {
    review: deleteField(),
    originalAmount: 500,
    paidAmount: 500,
    remainingAmount: 0,
    status: 'paid',
    settledAt: new Date().toISOString(),
    updatedAt: serverTimestamp(),
  })
  approveReview.update(doc(lenderDatabase, 'ledgerReviews', reviewId), {
    status: 'approved',
    resolvedByUid: lenderUid,
    resolvedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })
  approveReview.set(doc(lenderDatabase, 'ledgerActivities', 'already-paid-accepted'), {
    ...activity('repayment_accepted', lenderUid, lenderPhone, lender.name, 'accepted', 500),
    dueId: 'already-paid-review-due',
    sourceId: reviewId,
    lender,
    borrower,
    eventDate: '2026-09-20',
    note: 'Paid in full',
  })
  approveReview.set(doc(lenderDatabase, 'ledgerActivities', 'already-paid-completed'), {
    ...activity('due_marked_paid', lenderUid, lenderPhone, lender.name, 'paid', 500),
    dueId: 'already-paid-review-due',
    sourceId: reviewId,
    lender,
    borrower,
  })
  await assertSucceeds(approveReview.commit())
  const reviewedDue = await getDoc(doc(borrowerDatabase, 'ledgerEntries', 'already-paid-review-due'))
  const reviewHistory = await getDoc(doc(borrowerDatabase, 'ledgerReviews', reviewId))
  if (!reviewedDue.exists() || reviewedDue.data().status !== 'paid' || reviewHistory.data().status !== 'approved') {
    throw new Error('Accepted already-paid review did not retain paid due and approved review history.')
  }

  await assertSucceeds(getDoc(doc(lenderDatabase, 'ledgerEntries', dueId)))
  await assertSucceeds(getDoc(doc(borrowerDatabase, 'ledgerEntries', dueId)))
  await assertFails(getDoc(doc(strangerDatabase, 'ledgerEntries', dueId)))

  const submitRepayment = (requestId, amount, targetDueId = dueId, proofScreenshots) => runTransaction(borrowerDatabase, async (transaction) => {
    const entryRef = doc(borrowerDatabase, 'ledgerEntries', targetDueId)
    const requestRef = doc(borrowerDatabase, 'repaymentRequests', requestId)
    await transaction.get(entryRef)
    const request = {
      ...repayment(requestId, amount),
      dueId: targetDueId,
      ...(proofScreenshots ? { proofScreenshots } : {}),
      ...(targetDueId === dueId ? {} : {
        proofScreenshots: proofScreenshots ?? [{
          ...screenshot(requestId),
          path: `ledgerEntries/${targetDueId}/${borrowerUid}/proof.png`,
        }],
      }),
    }
    if (requestId === 'payment-400') transaction.set(marker(borrowerDatabase, borrowerUid, 'd'), decision)
    transaction.set(requestRef, request)
    transaction.update(entryRef, {
      pendingRepaymentId: requestId,
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
    transaction.set(doc(borrowerDatabase, 'ledgerActivities', `${requestId}-submitted`), {
      ...activity('repayment_submitted', borrowerUid, borrowerPhone, borrower.name, 'pending', amount),
      dueId: targetDueId,
      sourceId: requestId,
      note: 'Paid offline',
    })
  })

  await assertSucceeds(submitRepayment('payment-400', 400))
  await assertFails(submitRepayment('payment-duplicate', 100))
  await assertFails(submitRepayment('payment-multiple-screenshots', 100, 'rejection-due', [
    { ...screenshot('payment-multiple-screenshots-1'), path: `ledgerEntries/rejection-due/${borrowerUid}/proof-1.png` },
    { ...screenshot('payment-multiple-screenshots-2'), path: `ledgerEntries/rejection-due/${borrowerUid}/proof-2.png` },
  ]))
  await assertFails(submitRepayment('payment-too-large', 1001, 'rejection-due'))
  await assertFails(submitRepayment('payment-sub-paise', 0.009, 'rejection-due'))
  await assertFails(updateDoc(doc(borrowerDatabase, 'repaymentRequests', 'payment-400'), {
    status: 'accepted',
    reviewedAt: serverTimestamp(),
    reviewedBy: borrowerUid,
  }))

  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'payment-400')
    const entryRef = doc(lenderDatabase, 'ledgerEntries', dueId)
    await Promise.all([transaction.get(requestRef), transaction.get(entryRef)])
    transaction.update(requestRef, {
      status: 'accepted',
      reviewedAt: serverTimestamp(),
      reviewedBy: lenderUid,
    })
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 400,
      remainingAmount: 600,
      status: 'partially_paid',
      lastRepaymentId: 'payment-400',
      pendingRepaymentId: deleteField(),
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
    transaction.set(doc(lenderDatabase, 'ledgerActivities', 'payment-400-accepted'), {
      ...activity('repayment_accepted', lenderUid, lenderPhone, lender.name, 'accepted', 400),
      sourceId: 'payment-400',
      note: 'Paid offline',
    })
  }))

  let entrySnapshot = await getDoc(doc(lenderDatabase, 'ledgerEntries', dueId))
  if (entrySnapshot.data().paidAmount !== 400 || entrySnapshot.data().remainingAmount !== 600) {
    throw new Error('First partial payment did not produce expected 400 paid / 600 remaining balance.')
  }

  await assertFails(runTransaction(lenderDatabase, async (transaction) => {
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'payment-400')
    const entryRef = doc(lenderDatabase, 'ledgerEntries', dueId)
    await Promise.all([transaction.get(requestRef), transaction.get(entryRef)])
    transaction.update(entryRef, {
      paidAmount: 800,
      remainingAmount: 200,
      lastRepaymentId: 'payment-400',
      updatedAt: serverTimestamp(),
    })
  }))

  await assertSucceeds(submitRepayment('payment-600', 600))
  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'payment-600')
    const entryRef = doc(lenderDatabase, 'ledgerEntries', dueId)
    await Promise.all([transaction.get(requestRef), transaction.get(entryRef)])
    transaction.update(requestRef, {
      status: 'accepted',
      reviewedAt: serverTimestamp(),
      reviewedBy: lenderUid,
    })
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 1000,
      remainingAmount: 0,
      status: 'paid',
      settledAt: new Date().toISOString(),
      lastRepaymentId: 'payment-600',
      pendingRepaymentId: deleteField(),
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  entrySnapshot = await getDoc(doc(lenderDatabase, 'ledgerEntries', dueId))
  if (!entrySnapshot.exists() || entrySnapshot.data().status !== 'paid' || entrySnapshot.data().remainingAmount !== 0) {
    throw new Error('Paid due was removed or retained an outstanding balance.')
  }

  await assertSucceeds(submitRepayment('payment-rejected', 50, 'rejection-due'))
  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'payment-rejected')
    const entryRef = doc(lenderDatabase, 'ledgerEntries', 'rejection-due')
    await Promise.all([transaction.get(requestRef), transaction.get(entryRef)])
    transaction.update(requestRef, {
      status: 'rejected',
      reviewedAt: serverTimestamp(),
      reviewedBy: lenderUid,
    })
    transaction.update(entryRef, {
      pendingRepaymentId: deleteField(),
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))
  await assertFails(deleteDoc(doc(lenderDatabase, 'ledgerEntries', 'rejection-due')))

  await assertFails(setDoc(doc(borrowerDatabase, 'ledgerActivities', 'borrower-submitted'), activity(
    'repayment_submitted',
    borrowerUid,
    borrowerPhone,
    borrower.name,
    'pending',
    400,
  )))
  await assertFails(setDoc(doc(borrowerDatabase, 'ledgerActivities', 'borrower-accepted'), activity(
    'repayment_accepted',
    borrowerUid,
    borrowerPhone,
    borrower.name,
    'accepted',
    400,
  )))
  await assertFails(setDoc(doc(borrowerDatabase, 'ledgerActivities', 'borrower-spoofed-name'), activity(
    'repayment_submitted',
    borrowerUid,
    borrowerPhone,
    'Spoofed borrower',
    'pending',
    400,
  )))
  await assertFails(setDoc(doc(lenderDatabase, 'ledgerActivities', 'lender-accepted'), activity(
    'repayment_accepted',
    lenderUid,
    lenderPhone,
    lender.name,
    'accepted',
    400,
  )))

  const activityQuery = query(
    collection(borrowerDatabase, 'ledgerActivities'),
    or(
      where('lenderPhone', '==', borrowerPhone),
      where('borrowerPhone', '==', borrowerPhone),
    ),
  )
  await assertSucceeds(getDocs(activityQuery))
  await assertFails(getDocs(query(
    collection(strangerDatabase, 'ledgerActivities'),
    or(
      where('lenderPhone', '==', borrowerPhone),
      where('borrowerPhone', '==', borrowerPhone),
    ),
  )))

  await assertSucceeds(updateDoc(doc(borrowerDatabase, 'users', borrowerUid), {
    name: 'Borrower Updated',
    updatedAt: serverTimestamp(),
  }))
  await assertFails(setDoc(doc(borrowerDatabase, 'ledgerActivities', 'borrower-renamed'), activity(
    'repayment_submitted',
    borrowerUid,
    borrowerPhone,
    'Borrower Updated',
    'pending',
    100,
  )))
  await assertSucceeds(updateDoc(doc(borrowerDatabase, 'ledgerEntries', dueId), {
    'borrower.name': 'Borrower Updated',
    updatedAt: serverTimestamp(),
  }))

  await assertFails(updateDoc(doc(lenderDatabase, 'ledgerEntries', dueId), {
    borrowerPhone: strangerPhone,
    updatedAt: serverTimestamp(),
  }))

  const lenderRecordedPayment = (amount, proofScreenshots = []) => ({
    dueId: lenderDirectDueId,
    lenderId: lenderUid,
    lenderPhone,
    borrowerPhone: offlineBorrowerPhone,
    participantPhones: [lenderPhone, offlineBorrowerPhone],
    payerName: offlineBorrower.name,
    amount,
    method: 'Cash',
    paidAt: '2026-09-21',
    proofScreenshots,
    note: 'Received offline',
    status: 'accepted',
    recordedBy: 'lender',
    createdAt: serverTimestamp(),
    reviewedAt: serverTimestamp(),
    reviewedBy: lenderUid,
  })

  await assertFails(setDoc(
    doc(lenderDatabase, 'repaymentRequests', 'direct-without-balance'),
    lenderRecordedPayment(100),
  ))

  await assertFails(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', lenderDirectDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-multiple-screenshots')
    await transaction.get(entryRef)
    transaction.set(requestRef, lenderRecordedPayment(100, [
      { ...screenshot('direct-multiple-screenshots-1'), path: `ledgerEntries/${lenderDirectDueId}/${lenderUid}/proof-1.png` },
      { ...screenshot('direct-multiple-screenshots-2'), path: `ledgerEntries/${lenderDirectDueId}/${lenderUid}/proof-2.png` },
    ]))
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 100,
      remainingAmount: 900,
      status: 'partially_paid',
      lastRepaymentId: 'direct-multiple-screenshots',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  await assertFails(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', decimalDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-sub-paise')
    await transaction.get(entryRef)
    transaction.set(requestRef, {
      ...lenderRecordedPayment(0.009),
      dueId: decimalDueId,
    })
    transaction.update(entryRef, {
      originalAmount: 0.3,
      paidAmount: 0.109,
      remainingAmount: 0.191,
      status: 'partially_paid',
      lastRepaymentId: 'direct-sub-paise',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', lenderDirectDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-400')
    await transaction.get(entryRef)
    transaction.set(marker(lenderDatabase, lenderUid, 'd'), decision)
    transaction.set(requestRef, lenderRecordedPayment(400, [
      { ...screenshot('direct-400'), path: 'ledgerEntries/' + lenderDirectDueId + '/' + lenderUid + '/excerpt.png' },
    ]))
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 400,
      remainingAmount: 600,
      status: 'partially_paid',
      lastRepaymentId: 'direct-400',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
    transaction.set(doc(lenderDatabase, 'ledgerActivities', 'direct-400-recorded'), {
      ...activity('payment_recorded', lenderUid, lenderPhone, lender.name, 'accepted', 400),
      dueId: lenderDirectDueId,
      sourceId: 'direct-400',
      borrower: offlineBorrower,
      borrowerPhone: offlineBorrowerPhone,
      participantPhones: [lenderPhone, offlineBorrowerPhone],
      method: 'Cash',
      note: 'Received offline',
    })
  }))

  const directPartialDue = await getDoc(doc(lenderDatabase, 'ledgerEntries', lenderDirectDueId))
  if (directPartialDue.data().paidAmount !== 400 || directPartialDue.data().remainingAmount !== 600) {
    throw new Error('Lender-recorded partial payment did not update exact balance.')
  }
  await assertSucceeds(getDoc(doc(offlineBorrowerDatabase, 'repaymentRequests', 'direct-400')))
  await assertFails(getDoc(doc(strangerDatabase, 'repaymentRequests', 'direct-400')))
  await assertFails(updateDoc(doc(lenderDatabase, 'repaymentRequests', 'direct-400'), { note: 'Changed later' }))

  await assertFails(runTransaction(borrowerDatabase, async (transaction) => {
    const entryRef = doc(borrowerDatabase, 'ledgerEntries', lenderDirectDueId)
    const requestRef = doc(borrowerDatabase, 'repaymentRequests', 'borrower-spoofed-direct')
    await transaction.get(entryRef)
    transaction.set(requestRef, lenderRecordedPayment(100))
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 500,
      remainingAmount: 500,
      status: 'partially_paid',
      lastRepaymentId: 'borrower-spoofed-direct',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  await assertFails(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', lenderDirectDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-overpayment')
    await transaction.get(entryRef)
    transaction.set(requestRef, lenderRecordedPayment(601))
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 1001,
      remainingAmount: -1,
      status: 'partially_paid',
      lastRepaymentId: 'direct-overpayment',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', lenderDirectDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-600')
    await transaction.get(entryRef)
    transaction.set(requestRef, lenderRecordedPayment(600))
    transaction.update(entryRef, {
      originalAmount: 1000,
      paidAmount: 1000,
      remainingAmount: 0,
      status: 'paid',
      settledAt: new Date().toISOString(),
      lastRepaymentId: 'direct-600',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  const directPaidDue = await getDoc(doc(offlineBorrowerDatabase, 'ledgerEntries', lenderDirectDueId))
  if (!directPaidDue.exists() || directPaidDue.data().status !== 'paid' || directPaidDue.data().remainingAmount !== 0) {
    throw new Error('Lender-recorded full payment did not retain paid due.')
  }

  await assertSucceeds(runTransaction(lenderDatabase, async (transaction) => {
    const entryRef = doc(lenderDatabase, 'ledgerEntries', decimalDueId)
    const requestRef = doc(lenderDatabase, 'repaymentRequests', 'direct-decimal-020')
    await transaction.get(entryRef)
    transaction.set(requestRef, {
      ...lenderRecordedPayment(0.2),
      dueId: decimalDueId,
    })
    transaction.update(entryRef, {
      originalAmount: 0.3,
      paidAmount: 0.3,
      remainingAmount: 0,
      status: 'paid',
      settledAt: new Date().toISOString(),
      lastRepaymentId: 'direct-decimal-020',
      historyStarted: true,
      updatedAt: serverTimestamp(),
    })
  }))

  const proofPath = `ledgerEntries/${dueId}/${borrowerUid}/storage-proof.png`
  const borrowerStorage = testEnvironment
    .authenticatedContext(borrowerUid, { phone_number: borrowerPhone })
    .storage('gs://demo-tallyback.firebasestorage.app')
  await assertSucceeds(uploadString(
    storageRef(borrowerStorage, proofPath),
    'payment-proof',
    'raw',
    { contentType: 'image/png' },
  ))
  const lenderStorage = testEnvironment
    .authenticatedContext(lenderUid, { phone_number: lenderPhone })
    .storage('gs://demo-tallyback.firebasestorage.app')
  await assertSucceeds(getMetadata(storageRef(lenderStorage, proofPath)))
  await assertFails(deleteObject(storageRef(borrowerStorage, proofPath)))
  const strangerStorage = testEnvironment
    .authenticatedContext('stranger', { phone_number: strangerPhone })
    .storage('gs://demo-tallyback.firebasestorage.app')
  await assertFails(getMetadata(storageRef(strangerStorage, proofPath)))
  await assertFails(uploadString(
    storageRef(strangerStorage, `ledgerEntries/${dueId}/stranger/proof.png`),
    'not-allowed',
    'raw',
    { contentType: 'image/png' },
  ))

  const lenderProofPath = `ledgerEntries/${lenderDirectDueId}/${lenderUid}/lender-proof.png`
  await assertSucceeds(uploadString(
    storageRef(lenderStorage, lenderProofPath),
    'lender-payment-proof',
    'raw',
    { contentType: 'image/png' },
  ))
  const offlineBorrowerStorage = testEnvironment
    .authenticatedContext('offline-friend-after-signup', { phone_number: offlineBorrowerPhone })
    .storage('gs://demo-tallyback.firebasestorage.app')
  await assertSucceeds(getMetadata(storageRef(offlineBorrowerStorage, lenderProofPath)))
  await assertFails(getMetadata(storageRef(strangerStorage, lenderProofPath)))
  await assertSucceeds(deleteObject(storageRef(lenderStorage, lenderProofPath)))

  // The write saveSplitPage makes for a brand-new split: the page, a private
  // contact, and an open due with its creation activity, in one batch.
  const splitId = 'rules-test-split'
  const splitRecipientId = 'member-abc123abc123'
  const splitEntryId = `split-${splitId}-${splitRecipientId}`
  const createSplit = writeBatch(lenderDatabase)
  createSplit.set(doc(lenderDatabase, 'splitPages', splitId), {
    title: 'Rules test split',
    description: '',
    active: true,
    currency: 'INR',
    ownerUid: lenderUid,
    ownerName: lender.name,
    recipients: [{ id: splitRecipientId, name: borrower.name, amount: 500, status: 'pending', ledgerEntryId: splitEntryId }],
    totalAmount: 500,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }, { merge: true })
  createSplit.set(doc(lenderDatabase, 'splitPages', splitId, 'contacts', splitRecipientId), {
    recipientId: splitRecipientId,
    name: borrower.name,
    phone: borrowerPhone,
    updatedAt: serverTimestamp(),
  })
  createSplit.set(doc(lenderDatabase, 'ledgerEntries', splitEntryId), {
    lender,
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 500,
    originalAmount: 500,
    paidAmount: 0,
    remainingAmount: 500,
    occasion: 'Rules test split',
    method: 'Personal funds',
    date: '2026-10-01',
    status: 'open',
    historyStarted: false,
    createdBy: lenderUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }, { merge: false })
  createSplit.set(doc(lenderDatabase, 'ledgerActivities', 'split-due-created'), {
    ...activity('due_created', lenderUid, lenderPhone, lender.name, 'open', 500),
    dueId: splitEntryId,
    sourceId: splitEntryId,
    method: 'Personal funds',
    eventDate: '2026-10-01',
  })
  await assertSucceeds(createSplit.commit())
  await assertSucceeds(getDoc(doc(testEnvironment.unauthenticatedContext().firestore(), 'splitPages', splitId)))
  await assertFails(getDoc(doc(borrowerDatabase, 'splitPages', splitId, 'contacts', splitRecipientId)))
  await assertSucceeds(getDocs(query(collection(lenderDatabase, 'splitPages'), where('ownerUid', '==', lenderUid))))
  await assertFails(getDocs(query(collection(borrowerDatabase, 'splitPages'), where('active', '==', true))))
  await assertFails(getDocs(query(collection(borrowerDatabase, 'splitPages'), where('ownerUid', '==', lenderUid))))
  await assertSucceeds(getDoc(doc(borrowerDatabase, 'ledgerEntries', splitEntryId)))
  await assertFails(getDoc(doc(strangerDatabase, 'ledgerEntries', splitEntryId)))
  await assertFails(deleteDoc(doc(lenderDatabase, 'ledgerEntries', splitEntryId)))

  // Reading the entry of a member who has no due yet (added by name only) is
  // refused, not returned empty, so saveSplitPage must treat it as missing.
  await assertFails(getDoc(doc(lenderDatabase, 'ledgerEntries', `split-${splitId}-member-nophone00000`)))

  // Editing that split: the owner adds their own paid share, a name-only member
  // is listed with no due, and the pending due is rewritten in full on merge.
  const ownerRecipientId = 'member-owner0000000'
  const editSplit = writeBatch(lenderDatabase)
  editSplit.set(doc(lenderDatabase, 'splitPages', splitId), {
    title: 'Rules test split',
    description: '',
    active: true,
    currency: 'INR',
    ownerUid: lenderUid,
    ownerName: lender.name,
    recipients: [
      { id: ownerRecipientId, name: lender.name, amount: 500, status: 'paid', paidAt: '2026-10-01T00:00:00.000Z' },
      { id: splitRecipientId, name: borrower.name, amount: 500, status: 'pending', ledgerEntryId: splitEntryId },
      { id: 'member-nophone00000', name: 'No number yet', amount: 500, status: 'pending' },
    ],
    totalAmount: 1500,
    updatedAt: serverTimestamp(),
  }, { merge: true })
  editSplit.set(doc(lenderDatabase, 'splitPages', splitId, 'contacts', ownerRecipientId), {
    recipientId: ownerRecipientId,
    name: lender.name,
    phone: lenderPhone,
    updatedAt: serverTimestamp(),
  })
  editSplit.set(doc(lenderDatabase, 'ledgerEntries', splitEntryId), {
    lender,
    borrower,
    lenderPhone,
    borrowerPhone,
    participantPhones: [lenderPhone, borrowerPhone],
    amount: 500,
    originalAmount: 500,
    paidAmount: 0,
    remainingAmount: 500,
    occasion: 'Rules test split',
    method: 'Personal funds',
    date: '2026-10-02',
    status: 'open',
    createdBy: lenderUid,
    updatedAt: serverTimestamp(),
  }, { merge: true })
  editSplit.set(doc(lenderDatabase, 'ledgerActivities', 'split-due-edited'), {
    ...activity('due_edited', lenderUid, lenderPhone, lender.name, 'open', 500),
    dueId: splitEntryId,
    sourceId: splitEntryId,
    method: 'Personal funds',
    eventDate: '2026-10-02',
  })
  await assertSucceeds(editSplit.commit())

  const removeSplitMember = writeBatch(lenderDatabase)
  removeSplitMember.update(doc(lenderDatabase, 'splitPages', splitId), {
    recipients: [{ id: ownerRecipientId, name: lender.name, amount: 500, status: 'paid' }],
    totalAmount: 500,
    active: false,
    updatedAt: serverTimestamp(),
  })
  removeSplitMember.delete(doc(lenderDatabase, 'splitPages', splitId, 'contacts', splitRecipientId))
  removeSplitMember.delete(doc(lenderDatabase, 'ledgerEntries', splitEntryId))
  await assertSucceeds(removeSplitMember.commit())
  await assertFails(getDoc(doc(borrowerDatabase, 'ledgerEntries', splitEntryId)))
  await assertFails(getDoc(doc(testEnvironment.unauthenticatedContext().firestore(), 'splitPages', splitId)))
  await assertSucceeds(getDoc(doc(lenderDatabase, 'splitPages', splitId)))

  // Two open sessions receive the cutoff, even after losing private-data access.
  const revocationUid = 'revocation-test-owner'
  const oldSession = testEnvironment.authenticatedContext(revocationUid, {
    phone_number: lenderPhone, auth_time: 100,
  })
  const sameSecondSession = testEnvironment.authenticatedContext(revocationUid, {
    phone_number: lenderPhone, auth_time: 101,
  })
  const freshSession = testEnvironment.authenticatedContext(revocationUid, {
    phone_number: lenderPhone, auth_time: 102,
  })
  const sessionDoc = (context) => doc(context.firestore(), 'authSessions', revocationUid)
  await assertSucceeds(getDoc(sessionDoc(oldSession)))
  await assertFails(setDoc(sessionDoc(oldSession), { revokedBefore: 101 }))
  await assertFails(getDoc(doc(lenderDatabase, 'authSessions', revocationUid)))
  await assertFails(getDocs(collection(oldSession.firestore(), 'authSessions')))
  await assertSucceeds(getDoc(doc(oldSession.firestore(), 'ledgerEntries', dueId)))
  // Wait for both server subscriptions before writing the cutoff. A cached
  // snapshot or an initial read after revocation does not prove live delivery.
  const watchRevocation = (context) => {
    const ready = Promise.withResolvers()
    const delivered = Promise.withResolvers()
    const stop = onSnapshot(sessionDoc(context), { includeMetadataChanges: true }, (snapshot) => {
      if (snapshot.metadata.fromCache) return
      if (!snapshot.exists()) ready.resolve()
      if (snapshot.data()?.revokedBefore === 101) delivered.resolve()
    }, (err) => { ready.reject(err); delivered.reject(err) })
    return { ready: ready.promise, delivered: delivered.promise, stop }
  }
  const watches = [oldSession, sameSecondSession].map(watchRevocation)
  const timeout = AbortSignal.timeout(20000)
  try {
    await Promise.race([
      Promise.all([
        ...watches.map(watch => watch.delivered),
        Promise.all(watches.map(watch => watch.ready)).then(() =>
          testEnvironment.withSecurityRulesDisabled(async (context) => {
            await setDoc(sessionDoc(context), { revokedBefore: 101 })
          })),
      ]),
      new Promise((_, reject) => timeout.addEventListener('abort', () => reject(new Error('Live sign-out signal timed out')))),
    ])
  } finally {
    watches.forEach(watch => watch.stop())
  }
  for (const revoked of [oldSession, sameSecondSession]) {
    await assertFails(getDoc(doc(revoked.firestore(), 'ledgerEntries', dueId)))
    await assertFails(getDoc(doc(revoked.firestore(), 'users', revocationUid)))
    await assertFails(getDocs(collection(revoked.firestore(), 'users', revocationUid, 'contacts')))
    await assertFails(setDoc(doc(revoked.firestore(), 'users', revocationUid, 'contacts', '9154195668'), {
      ...borrower, source: 'manual', updatedAt: serverTimestamp(),
    }))
    await assertFails(getDoc(doc(revoked.firestore(), 'upiProfiles', lenderPhone)))
    await assertFails(uploadString(storageRef(revoked.storage(), `ledgerEntries/new-upload/${revocationUid}/proof.png`), 'proof', 'raw', { contentType: 'image/png' }))
    await assertSucceeds(getDoc(sessionDoc(revoked)))
    await assertFails(deleteDoc(sessionDoc(revoked)))
  }
  await assertSucceeds(getDoc(doc(freshSession.firestore(), 'ledgerEntries', dueId)))
  await assertSucceeds(uploadString(storageRef(freshSession.storage(), `ledgerEntries/new-upload/${revocationUid}/proof.png`), 'proof', 'raw', { contentType: 'image/png' }))
  for (const revoked of [oldSession, sameSecondSession]) {
    const proof = storageRef(revoked.storage(), `ledgerEntries/new-upload/${revocationUid}/proof.png`)
    await assertFails(getMetadata(proof))
    await assertFails(deleteObject(proof))
  }
  console.log('Session revocation: live signals on two devices, private access denied for old/same-second tokens, metadata protected, fresh login accepted.')

  console.log('Firestore and Storage rules: borrower review, lender-recorded offline payments, partial balances, duplicate protection, retained paid dues, source-bound activity, immutable proof, immutable identities, owner-only UPI IDs, and private proof access passed.')
} finally {
  await testEnvironment.cleanup()
}
