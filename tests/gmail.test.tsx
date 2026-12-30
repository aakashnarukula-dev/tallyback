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
const item: Suggestion = { receivedAt:1737311400000, amount:1200.5, date, direction:'credit', method:'UPI', id:'id', key:'mock', bank:'hdfcbank.com',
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
    expect(result.items[0].receivedAt).toEqual(1737311400000)
    expect(result.items[0]).not.toHaveProperty('context')
    expect(result.items[0]).not.toHaveProperty('reference')
    await scan(connection,'u',[friend],signal,cache)
    expect(mock).toHaveBeenCalledTimes(4)
    const other = await scan(connection,'other',[friend],signal,new Map())
    expect(other.items[0].key).not.toEqual(result.items[0].key)
    for (const [url] of mock.mock.calls) expect(url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/')).toBe(true)
  })
  it('deduplicates shared references across inboxes while retaining older decision keys', async () => {
    let body = text
    vi.stubGlobal('fetch', async (url:string) => Response.json(url.includes('messages?') ? {messages:[{id:'a'}]} : message(body)))
    const read = async (email:string) => (await scan({...connection,email}, 'u', [friend],
      new AbortController().signal, new Map())).items[0]
    const first = await read('first@example.com')
    const other = await read('other@example.com')
    expect(first.key).toEqual(other.key)
    expect(first.legacyKey).not.toEqual(other.legacyKey)
    body = text.replace('123456789012','987654321098')
    expect((await read('other@example.com')).key).not.toEqual(first.key)
    body = text.replace('UTR: 123456789012.', '')
    expect((await read('first@example.com')).key).not.toEqual((await read('other@example.com')).key)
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

describe('Short UPI labels and balance clauses', () => {
  const bankAlert = (direction = 'Debited', leg = 'DR', label = 'ANAN', handle = '1234.abc@bank') =>
    'IndusInd Bank Dear Owner, Your IndusInd Bank Account No. XX0 has been ' + direction +
    ' for INR 1,235.25 towards UPI/100000000001/' + leg + '/' + label + '/TEST/' + handle +
    ' . The balance available in your Account is INR 5,000.00. For any further assistance contact us.'
  const person = { name:'Ananya', phone:'+919000000004' }
  it.each([['Credited','CR','credit'],['Debited','DR','debit']])('uses %s amount, never the available balance', (word, leg, direction) => {
    const alert = message(bankAlert(word,leg),'alerts@indusind.bank.in')
    alert.payload.headers[1].value = 'mx.google.com; dmarc=pass header.from=indusind.bank.in'
    const parsed = extract(alert)?.transfer
    expect(parsed).toMatchObject({direction,amount:1235.25,reference:'100000000001',bankLabel:'ANAN'})
    expect(parsed!.context).not.toContain('5,000')
    expect(matchContacts(parsed!,[person,friend])).toEqual({candidates:[person],uncertain:true})
  })
  it('leaves all same-prefix choices unconfirmed and does not guess from a short handle', () => {
    const other = {name:'Anand',phone:'+919000000005'}
    const parsed = parseTransfer(bankAlert(),date)!
    expect(matchContacts(parsed,[person,other])?.candidates).toEqual([person,other])
    expect(matchContacts(parsed,[friend])).toBeNull()
    expect(matchContacts(parseTransfer(bankAlert('Credited','CR','XXXX','9000000002@bank'),date)!,[friend]))
      .toEqual({candidates:[friend],uncertain:true})
  })
  it('rejects contradictory directions, merchant QR codes and multi-transfer notices', () => {
    expect(parseTransfer(bankAlert('Credited','DR'),date)).toBeNull()
    expect(matchContacts(parseTransfer(bankAlert('Debited','DR','ANAN','paytmqr123@bank'),date)!,[person])).toBeNull()
    expect(parseTransfer('INR 40 credited. Balance available INR 300. INR 60 debited.',date)).toBeNull()
    expect(parseTransfer('INR 300 debited towards RAZORPAY PAYMENTS P. The balance available INR 40.',date)).toBeNull()
  })
})

describe('Gmail rate limits and incomplete scans', () => {
  afterEach(() => vi.useRealTimers())
  it('spaces full message reads and retries a rate-limited alert', async () => {
    vi.useFakeTimers()
    const times: number[] = []
    const mock = vi.fn(async (url:string) => {
      if (url.includes('messages?')) return Response.json({messages:[{id:'a'},{id:'b'}]})
      times.push(Date.now())
      if (times.length === 1) return Response.json({error:{errors:[{reason:'userRateLimitExceeded'}]}},{status:403})
      return Response.json(message())
    })
    vi.stubGlobal('fetch',mock)
    const pending = scan(connection,'uid',[friend],new AbortController().signal,new Map())
    await vi.advanceTimersByTimeAsync(3500)
    expect(await pending).toMatchObject({failed:0,count:2})
    expect(times.length).toBe(3)
    expect(times[1]-times[0]).toBeGreaterThanOrEqual(650)
    expect(times[2]-times[0]).toBeGreaterThanOrEqual(1000)
  })
  it('does not count an unread message as checked or retry access denials', async () => {
    const mock = vi.fn(async (url:string) => url.includes('messages?') ?
      Response.json({messages:[{id:'denied'}]}) : Response.json({error:{message:'Permission denied'}},{status:403}))
    vi.stubGlobal('fetch',mock)
    expect(await scan(connection,'uid',[friend],new AbortController().signal,new Map())).toMatchObject({failed:1,count:0})
    expect(mock).toHaveBeenCalledTimes(2)
  })
  it('cancels a retry on account switch', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const mock = vi.fn(async () => new Response('',{status:429}))
    vi.stubGlobal('fetch',mock)
    const pending=scan(connection,'uid',[friend],controller.signal,new Map())
    await vi.advanceTimersByTimeAsync(100)
    controller.abort()
    await expect(pending).rejects.toMatchObject({name:'AbortError'})
    await vi.advanceTimersByTimeAsync(10000)
    expect(mock).toHaveBeenCalledOnce()
  })
})

describe('Home tuition receipts', () => {
  const subject = 'Home Tuition Fee of ₹ 1015.8 is successful'
  const body = 'Home Tuition Fee For 91XXXX0002 ₹1015.8 Txn. ID : NB1234567890 ' +
    'Txn. Status : Successful Debited From Credit Card XXXXXXXXXXXX9999 ₹1015.8 ' +
    'Transfer Amount ₹1000 Convenience Fee Inclusive Of GST [c] ₹15.8 Category Home Tuition Fee'
  const receipt = (content = body, title = subject) => ({
    id: 'receipt', internalDate: '1737311400000',
    payload: { mimeType: 'text/html', headers: [
      {name: 'Subject', value: title},
      {name: 'From', value: 'Indus Appstore <noreply@indusappstore.com>'},
      {name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=indusappstore.com'},
    ], body: {data: btoa('<table><tr><td>' + content.replaceAll('₹','&#8377;') + '</td></tr></table>')} },
  })
  const disclosure = ' [C] Convenience fee is charged for payments via credit cards or debit cards to cover the cost of processing.'
  it('distinguishes a fee explanation from a second charge or a processing status', () => {
    const expected = {amount:1000, tuition:{suffix:'0002',fee:15.8}}
    const rows = body.replace('Amount ₹', 'Amount : ₹').replace('[c] ₹', '[c] : ₹')
    expect(extract(receipt(rows + disclosure))?.transfer).toMatchObject(expected)
    expect(extract(receipt(rows + ' Cost of processing.'))?.transfer).toMatchObject(expected)
    expect(extract(receipt(rows + ' Convenience fee is charged.'))?.transfer).toMatchObject(expected)
    for (const warning of ['Processing', 'Payment still processing', 'Refund pending',
      'Payment reversed', 'Convenience fee : ₹1', 'Transfer amount ₹1000']) {
      expect(extract(receipt(rows + disclosure + ' ' + warning))).toBeUndefined()
    }
  })
  it('handles Gmail multipart receipts with UTF-8 encoded subject and a PDF', () => {
    const title = '=?UTF-8?B?' + Buffer.from(subject).toString('base64') + '?='
    const original = receipt(body + disclosure, title)
    const mail = { ...original, payload:{headers:original.payload.headers, mimeType:'multipart/mixed', parts:[
      {mimeType:'multipart/alternative',parts:[
        {mimeType:'text/plain',body:{data:Buffer.from(body + disclosure).toString('base64url')}},
        {mimeType:'text/html',body:original.payload.body},
      ]},
      {mimeType:'application/pdf',filename:'PaymentReceipt.pdf',body:{attachmentId:'fake'}},
    ]}}
    expect(extract(mail)?.transfer).toMatchObject({amount:1000, tuition:{fee:15.8}})
    expect(extract(receipt(body, '=?UTF-8?B?bad?='))).toBeUndefined()
  })
  it('uses the transfer only and requires explicit selection even for one matching suffix', async () => {
    const parsed = extract(receipt())!.transfer
    expect(parsed).toMatchObject({direction:'debit', amount:1000, method:'Credit card', tuition:{fee:15.8,suffix:'0002'}})
    expect(parsed.excerpt).not.toMatch(/9999|0002|NB123|15\.8/)
    expect(matchContacts(parsed, [second])).toBeNull()
    expect(matchContacts(parsed, [friend, {...second,phone:'+919123450002'}])?.candidates).toHaveLength(2)
    const mock = vi.fn(async (url:string) => Response.json(url.includes('messages?') ? {messages:[{id:'receipt'}]} : receipt()))
    vi.stubGlobal('fetch',mock)
    const result = await scan(connection,'u',[friend,second],new AbortController().signal,new Map())
    expect(new URL(mock.mock.calls[0][0]).searchParams.get('q')).toContain('from:noreply@indusappstore.com')
    expect(result.items[0]).toMatchObject({uncertain:true,candidates:[friend]})
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({fillText:vi.fn(),fillRect:vi.fn()} as never)
    vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,YQ==')
    const onSave = vi.fn()
    render(<SuggestionRow item={result.items[0]} connection={connection} uid="test" owner={me} entries={[]} onSave={onSave} payments={[]} />)
    expect(screen.getByText(/20 Jan 2025.*12:00 AM IST/i)).toBeTruthy()
    await userEvent.click(screen.getByText('Possibly Neha · 0002'))
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('')
    expect(screen.getByText(/convenience fee is excluded/)).toBeTruthy()
    expect(onSave).not.toHaveBeenCalled()
  })
  it('rejects routine receipts, spoofed senders, failed and inconsistent transfers', () => {
    expect(extract(receipt(body.replace('Successful','Failed')))).toBeUndefined()
    expect(extract(receipt(body.replace('₹1000','₹900')))).toBeUndefined()
    expect(extract(receipt(body, 'Recharge of ₹1015.8 is successful'))).toBeUndefined()
    expect(extract(receipt(body + ' Transfer Amount ₹1000'))).toBeUndefined()
    const spoof = receipt()
    spoof.payload.headers[2].value = 'mx.google.com; dmarc=fail header.from=indusappstore.com'
    expect(extract(spoof)).toBeUndefined()
  })
})
