import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { LedgerEntry } from '../src/data'
import { parseTransfer, matchContacts, classifyLocally, eligibleDues } from '../src/gmail/analysis'
import { extract, scan, Expired, authorize, type Suggestion } from '../src/gmail/client'
import { SuggestionRow } from '../src/gmail/Review'

const me = { name:'Owner', phone:'+919000000001' }
const friend = { name:'Neha', phone:'+919000000002' }
const second = { name:'Neha Rao', phone:'+919000000003' }
const date = '2025-01-20'
const text = 'INR 1,200.50 credited from Neha via UPI. UTR: 123456789012. Available balance INR 2000.'
const connection = { email: 'test@example.com', token:'fixture', expires: Date.now()+60000 }
const entry: LedgerEntry = {id:'one', amount:1500, lender:me, borrower:friend, date, method:'UPI', status:'open', occasion:'Dinner'}
const item: Suggestion = { amount:1200.5, date, direction:'credit', method:'UPI', id:'id', key:'mock', bank:'hdfcbank.com',
  candidates:[friend,second], uncertain:true, excerpt:'INR 1,200.50 … credited', ai:'unclear' }
const message = (body = text, from = 'alerts@hdfcbank.com', result = 'pass') => ({
  id: 'msg1', internalDate: '1737311400000',
  payload: { mimeType:'multipart/alternative', headers:[
    {name:'From', value:from}, {name:'Authentication-Results', value:'mx.google.com; dmarc=' + result + ' header.from=hdfcbank.com'},
  ], parts:[{mimeType:'text/html', body:{data:btoa('<style>INR 250</style><b>' + body + '</b><img src="https://example.com">')}}] },
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
describe('Personal transfer detection', () => {
  it('separates transaction amounts, references and balances, with no private fields in proof', () => {
    expect(extract(message())?.transfer).toMatchObject({amount:1200.50, reference:'123456789012', date, direction:'credit', excerpt:item.excerpt})
  })
  it.each(['Rs. 1,23,456.78 debited towards Neha', 'You sent ₹123456.78 to Neha', 'Your account was debited INR123456.78 and Neha credited'])('recognises %s', s => {
    expect(parseTransfer(s,date)).toMatchObject({amount:123456.78,direction:'debit'})
  })
  it.each(['failed', 'OTP', 'reversed', 'declined', 'pending', 'mandate', 'P2M', 'merchant',
    'self transfer','refund','order id', 'subscription', 'electricity', 'cashback', 'recharge','debit card', 'not debited'])('excludes %s', word => {
    expect(parseTransfer('INR 800 debited to Neha ' + word,date)).toBeNull()
  })
  it.each(['INR 100 and INR 200 credited from Neha','INR 0.001 debited to Neha', 'Rs. 0 credited', 'INR 12,34 debited', 'INR 800 credited and debited'])('avoids ambiguous amount/direction %s', body => {
    expect(parseTransfer(body,date)).toBeNull()
  })
  it('filters shops, greetings and handles, asks about ambiguous names', () => {
    const check = (body: string) => matchContacts(parseTransfer(body,date)!, [friend, second])
    expect(check('INR 25 paid to Neha Stores')).toBeNull()
    expect(check('Dear Neha, INR 25 paid to Salim')).toBeNull()
    expect(check('INR 25 paid to neha@bank')).toBeNull()
    expect(check('INR 25 paid to Nehal')).toBeNull()
    expect(check(text)).toMatchObject({candidates:[friend, second], uncertain:true})
  })
  it('rejects lookalike and unauthenticated senders, forwarded messages and OTP subjects', () => {
    expect(extract(message(text, 'alerts@evilhdfcbank.com'))).toBeUndefined()
    expect(extract(message(text, undefined,'fail'))).toBeUndefined()
    for (const subject of ['Fwd: payment','OTP 123456']) {
      const mail = message()
      mail.payload.headers.push({name:'Subject',value:subject})
      expect(extract(mail)).toBeUndefined()
    }
  })
  it('matches the correct phone, role, remaining amount and open state', () => {
    const list: LedgerEntry[] = [entry, {...entry,id:'pending',pendingRepaymentId:'p'}, {...entry,id:'sameName',borrower:second},
      {...entry,id:'paid',status:'paid'}, {...entry,id:'partial',paidAmount:900}, {...entry,id:'reverse',lender:friend,borrower:me}]
    expect(eligibleDues(item,friend,me,list).map(e=>e.id)).toEqual(['one'])
    expect(eligibleDues({...item,direction:'debit'},friend,me,list).map(e=>e.id)).toEqual(['reverse'])
  })
  it('constrains on-device output and always closes the model session', async () => {
    const destroy = vi.fn()
    vi.stubGlobal('LanguageModel', { availability: async ()=>'available',create:async()=>({prompt:async()=>'{"amount":9}',destroy}) })
    expect(await classifyLocally(text,new AbortController().signal)).toBe('unclear')
    expect(destroy).toHaveBeenCalledOnce()
  })
})
describe('Read-only inbox', () => {
  it('fetches new messages once and deduplicates matching UTRs per account', async () => {
    const mock = vi.fn(async (url:string) => Response.json(url.includes('messages?') ? {messages:[{id:'a'},{id:'b'}]} : message()))
    vi.stubGlobal('fetch',mock)
    const signal = new AbortController().signal
    const cache = new Map()
    const result = await scan(connection,'u',[friend], signal,cache)
    expect(result.failed).toBe(0)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).not.toHaveProperty('context')
    expect(result.items[0]).not.toHaveProperty('reference')
    await scan(connection,'u',[friend],signal,cache)
    expect(mock).toHaveBeenCalledTimes(4)
    const other = await scan(connection,'other',[friend],signal,new Map())
    expect(other.items[0].key).not.toEqual(result.items[0].key)
    for (const [url] of mock.mock.calls) expect(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/')).toBe(true)
  })
  it('handles expired and missing access without connecting', async () => {
    vi.stubGlobal('fetch',async()=>new Response('',{status:401}))
    await expect(scan(connection,'u',[friend],new AbortController().signal,new Map())).rejects.toBeInstanceOf(Expired)
    await expect(authorize(new AbortController().signal)).rejects.toThrow()
  })
})
describe('Review and sharing consent', () => {
  it('requires choosing the person, due and sharing permission before saving', async () => {
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({fillText:vi.fn(),fillRect:vi.fn()} as never)
    vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,YQ==')
    const onSave = vi.fn(async()=>{})
    const user = userEvent.setup()
    render(<SuggestionRow item={item} connection={connection} uid="test" owner={me} entries={[entry]} onSave={onSave} payments={[]} />)
    await user.click(screen.getByText('Check contact'))
    const person = screen.getByRole('combobox')
    await user.selectOptions(person,second.phone)
    expect(screen.getByText(/No eligible due/)).toBeTruthy()
    await user.selectOptions(person,friend.phone)
    await user.selectOptions(screen.getByLabelText(/How should/),entry.id)
    const save = screen.getByText('Record payment') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await user.click(screen.getByRole('checkbox'))
    expect(save.disabled).toBe(false)
    await user.clear(screen.getByLabelText(/Payment date/))
    expect(save.disabled).toBe(true)
    await user.type(screen.getByLabelText(/Payment date/),date)
    await user.click(screen.getByRole('checkbox'))
    expect(onSave).not.toHaveBeenCalled()
    await user.click(save)
    await waitFor(()=>expect(onSave).toHaveBeenCalledOnce())
    expect(onSave.mock.calls[0][0]).toMatchObject({amount:1200.50,contact:friend,entry,image:{name:'redacted-email-excerpt.png'}})
  })
})
