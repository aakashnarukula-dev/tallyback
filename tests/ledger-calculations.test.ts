import { describe, expect, it } from 'vitest'
import { LedgerEntry } from '../src/data'
import {
  allocateBulkPayment,
  applyApprovedPayment,
  applyRepaymentDecision,
  entryRemainingAmount,
  isPaidEntry,
  outstandingTotals,
  sortLedgerEntriesOldestFirst,
} from '../src/ledger-calculations'

const entry = (overrides: Partial<LedgerEntry> = {}): LedgerEntry => ({
  id: 'due-1',
  lender: { name: 'Lender', phone: '+919177216132' },
  borrower: { name: 'Borrower', phone: '+919154195668' },
  amount: 1000,
  originalAmount: 1000,
  paidAmount: 0,
  remainingAmount: 1000,
  occasion: 'Booking',
  method: 'UPI',
  date: '2026-09-21',
  status: 'open',
  ...overrides,
})

describe('partial repayment calculations', () => {
  it('applies one partial payment without closing due', () => {
    expect(applyApprovedPayment(entry(), 400)).toEqual({
      originalAmount: 1000,
      paidAmount: 400,
      remainingAmount: 600,
      status: 'partially_paid',
    })
  })

  it('supports multiple partial payments until remaining amount reaches zero', () => {
    const first = applyApprovedPayment(entry(), 400)
    const second = applyApprovedPayment(entry(first), 250)
    const final = applyApprovedPayment(entry(second), 350)

    expect(second).toMatchObject({ paidAmount: 650, remainingAmount: 350, status: 'partially_paid' })
    expect(final).toMatchObject({ paidAmount: 1000, remainingAmount: 0, status: 'paid' })
  })

  it('keeps repeated decimal payments at paise precision', () => {
    const decimalDue = entry({ amount: 0.3, originalAmount: 0.3, remainingAmount: 0.3 })
    const first = applyApprovedPayment(decimalDue, 0.1)
    const final = applyApprovedPayment(entry({ ...decimalDue, ...first }), 0.2)

    expect(first).toMatchObject({ paidAmount: 0.1, remainingAmount: 0.2, status: 'partially_paid' })
    expect(final).toMatchObject({ paidAmount: 0.3, remainingAmount: 0, status: 'paid' })
  })

  it('rejects zero and overpayment amounts', () => {
    expect(() => applyApprovedPayment(entry(), 0)).toThrow('greater than zero')
    expect(() => applyApprovedPayment(entry(), 1001)).toThrow('cannot exceed remaining due')
  })

  it('rejects sub-paise payment amounts instead of silently rounding them', () => {
    expect(() => applyApprovedPayment(entry(), 0.009)).toThrow('two decimal places')
    expect(() => applyApprovedPayment(entry(), 1e-9)).toThrow('two decimal places')
    expect(() => applyApprovedPayment(entry(), 10.001)).toThrow('two decimal places')
    expect(applyApprovedPayment(entry(), 0.01)).toMatchObject({ paidAmount: 0.01 })
  })

  it('updates balance only for accepted requests', () => {
    expect(applyRepaymentDecision(entry(), 400, 'rejected')).toEqual({
      originalAmount: 1000,
      paidAmount: 0,
      remainingAmount: 1000,
      status: 'open',
    })
    expect(applyRepaymentDecision(entry(), 400, 'accepted')).toMatchObject({
      paidAmount: 400,
      remainingAmount: 600,
      status: 'partially_paid',
    })
  })
})

describe('paid history and totals', () => {
  it('sorts ledger cards by displayed date from oldest to newest', () => {
    const entries = [
      entry({ id: 'aug-19', date: '2026-08-19' }),
      entry({ id: 'jun-19', date: '2026-06-19' }),
      entry({ id: 'aug-03-b', date: '2026-08-03' }),
      entry({ id: 'aug-03-a', date: '2026-08-03' }),
    ]

    expect(sortLedgerEntriesOldestFirst(entries).map((item) => item.id)).toEqual([
      'jun-19',
      'aug-03-a',
      'aug-03-b',
      'aug-19',
    ])
    expect(entries.map((item) => item.id)).toEqual(['aug-19', 'jun-19', 'aug-03-b', 'aug-03-a'])
  })

  it('retains original amount while paid due has zero remaining', () => {
    const paid = entry({ paidAmount: 1000, remainingAmount: 0, status: 'paid' })
    expect(isPaidEntry(paid)).toBe(true)
    expect(paid.amount).toBe(1000)
    expect(entryRemainingAmount(paid)).toBe(0)
  })

  it('excludes paid amount from totals and counts only remaining partial balance', () => {
    const open = entry({ id: 'open', amount: 300, originalAmount: 300, remainingAmount: 300 })
    const partial = entry({ id: 'partial', paidAmount: 400, remainingAmount: 600, status: 'partially_paid' })
    const paid = entry({ id: 'paid', paidAmount: 1000, remainingAmount: 0, status: 'paid' })

    expect(outstandingTotals([open, partial, paid], '+919177216132')).toEqual({ receivable: 900, payable: 0 })
    expect(outstandingTotals([open, partial, paid], '+919154195668')).toEqual({ receivable: 0, payable: 900 })
  })
})

describe('bulk payment allocation', () => {
  it('clears selected dues in order and reduces the last one', () => {
    const result = allocateBulkPayment(70000, [
      { id: 'a', remaining: 8000 },
      { id: 'b', remaining: 50000 },
      { id: 'c', remaining: 2000 },
      { id: 'd', remaining: 50000 },
    ])
    expect(result.unallocated).toBe(0)
    expect(result.allocations).toEqual([
      { id: 'a', amount: 8000, remaining: 8000, clears: true },
      { id: 'b', amount: 50000, remaining: 50000, clears: true },
      { id: 'c', amount: 2000, remaining: 2000, clears: true },
      { id: 'd', amount: 10000, remaining: 50000, clears: false },
    ])
  })

  it('reports money left over when selected dues are smaller', () => {
    const result = allocateBulkPayment(10000.5, [{ id: 'a', remaining: 8000 }])
    expect(result.allocations).toEqual([{ id: 'a', amount: 8000, remaining: 8000, clears: true }])
    expect(result.unallocated).toBe(2000.5)
  })

  it('ignores dues selected after the money runs out', () => {
    const result = allocateBulkPayment(5000, [{ id: 'a', remaining: 5000 }, { id: 'b', remaining: 100 }])
    expect(result.allocations.map(({ id }) => id)).toEqual(['a'])
  })
})
