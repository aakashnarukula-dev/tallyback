import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/firebase', () => ({
  isFirebaseConfigured: true,
  auth: { currentUser: { uid:'fixture', getIdTokenResult: async () => ({claims:{phone_number:'+919000000001'}}) } },
}))
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (auth, next) => { next(auth.currentUser); return () => {} },
}))
vi.mock('../src/firebase-ledger', () => ({
  getUserProfile: async () => ({name:'Owner',phone:'+919000000001'}),
  getUpiId: async () => null,
  subscribeToEntries: (_, update) => { update([]) },
}))
vi.mock('../src/firebase-contacts', () => ({
  canPickDeviceContacts: () => false,
  subscribeToContacts: (_, update) => { update([{name:'Neha',phone:'+919000000002'}]) },
}))
vi.mock('../src/firebase-repayments', () => ({subscribeToRepaymentRequests: vi.fn()}))
vi.mock('../src/firebase-reviews', () => ({subscribeToReviewRecords: vi.fn()}))
vi.mock('../src/firebase-activity', () => ({subscribeToActivities: vi.fn()}))

vi.mock('../src/gmail/decisions', () => ({
  watchDecisions: (_uid: string, update: (decisions: Map<string,string>)=>void) => {
    update(new Map())
    return () => {}
  },
}))

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('connects two inboxes through the profile and forgets only the selected account on disconnect', async () => {
  // jsdom has the dialog element but no modal methods.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.stubEnv('VITE_GMAIL_CLIENT_ID','fixture.apps.googleusercontent.com')
  const { default: App } = await import('../src/App')
  const user = userEvent.setup()
  const scope = 'https://www.googleapis.com/auth/gmail.readonly'
  const request = vi.fn()
  const revoke = vi.fn((_token, done) => done({success:true}))
  const initTokenClient = vi.fn(options => ({
    requestAccessToken(params: unknown) {
      request(params)
      options.callback({access_token:request.mock.calls.length < 3 ? 'fixture-only' : 'second-token',expires_in:3600,scope})
    },
  }))
  vi.stubGlobal('google',{accounts:{oauth2:{initTokenClient,revoke}}})
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const second = new Headers(init.headers).get('Authorization') === 'Bearer second-token'
    if (url.includes('/profile?')) return Response.json({emailAddress:second ? 'second@example.com' : 'fixture@example.com'})
    if (url.includes('/messages?')) return Response.json({messages:[{id:'demo'}]})
    return Response.json({
      id:'demo',internalDate:String(Date.now()),payload:{
        mimeType:'text/plain',body:{data:btoa(second ? 'INR 750 sent to Neha via UPI' : 'INR 550 credited from Neha via UPI')},
        headers:[{name:'From', value:'alerts@icicibank.com'}, {name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=icicibank.com'}],
      },
    })
  })
  vi.stubGlobal('fetch',fetch)
  render(<App />)
  const profile = await screen.findByRole('button',{name:/Open profile menu/})
  expect(screen.queryByText('Gmail suggestions')).toBeNull()
  expect(screen.queryByText('Connect Gmail')).toBeNull()
  await user.click(profile)
  await user.click(screen.getByText('Connect Gmail'))
  const dialog = await screen.findByRole('dialog',{name:'Gmail connection'})
  const connect = await within(dialog).findByText('Connect Gmail')
  expect(fetch).not.toHaveBeenCalled()
  await user.click(connect)
  expect(initTokenClient).toHaveBeenCalledWith(expect.objectContaining({scope,include_granted_scopes:false}))
  expect(request).toHaveBeenCalledWith({prompt:'select_account'})
  expect(await screen.findByText('fixture@example.com')).toBeTruthy()
  await user.click(screen.getByRole('button',{name:'Close Gmail settings'}))
  const inbox = await screen.findByRole('region',{name:'Gmail suggestions'})
  expect(await within(inbox).findByText('Neha')).toBeTruthy()
  expect(screen.queryByText('fixture@example.com')).toBeNull()
  expect(screen.queryByText('Disconnect Gmail')).toBeNull()
  await user.click(screen.getByRole('button',{name:'Activity'}))
  expect(screen.queryByRole('region',{name:'Gmail suggestions'})).toBeNull()
  await user.click(profile)
  await user.click(screen.getByText('Manage Gmail'))
  expect(await screen.findByText('fixture@example.com')).toBeTruthy()
  expect(request).toHaveBeenCalledOnce()
  await user.click(screen.getByText('Add second Gmail account'))
  expect(await screen.findByText(/already connected/)).toBeTruthy()
  await user.click(screen.getByText('Add second Gmail account'))
  expect(await screen.findByText('second@example.com')).toBeTruthy()
  expect(screen.queryByText('Add second Gmail account')).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
  await user.click(screen.getByRole('button',{name:'Close Gmail settings'}))
  await user.click(screen.getByRole('button',{name:'Dues'}))
  expect(await within(inbox).findByText('Sent')).toBeTruthy()
  expect(within(inbox).getByText('Received')).toBeTruthy()
  expect(within(inbox).getByText(/· Inbox 2/)).toBeTruthy()
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({fillText:vi.fn(),fillRect:vi.fn()} as never)
  vi.spyOn(HTMLCanvasElement.prototype,'toDataURL').mockReturnValue('data:image/png;base64,YQ==')
  await user.click(within(inbox).getByText('Sent'))
  expect(within(inbox).getByRole('link',{name:'Check original in Gmail'}).getAttribute('href')).toContain('authuser=second%40example.com')
  expect(fetch.mock.calls.filter(([url]) => url.includes('/messages/demo?'))).toHaveLength(2)
  await user.click(profile)
  await user.click(screen.getByText('Manage Gmail'))
  await user.click(await screen.findByRole('button',{name:'Disconnect Gmail fixture@example.com'}))
  await waitFor(()=>expect(within(inbox).queryByText('Received')).toBeNull())
  expect(within(inbox).getByText('Sent')).toBeTruthy()
  expect(revoke).toHaveBeenCalledWith('fixture-only',expect.any(Function))
  await user.click(screen.getByRole('button',{name:'Disconnect Gmail second@example.com'}))
  await waitFor(()=>expect(screen.queryByText('Gmail suggestions')).toBeNull())
  expect(screen.queryByText('fixture@example.com')).toBeNull()
  expect(revoke).toHaveBeenCalledTimes(2)
  expect(revoke).toHaveBeenCalledWith('second-token',expect.any(Function))
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})

it('restores two saved accounts on a fresh app load and keeps the healthy one scanning after an expiry', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_GMAIL_OFFLINE_CLIENT_ID','offline-fixture.apps.googleusercontent.com')
  const {auth} = await import('../src/firebase')
  auth!.currentUser!.getIdToken = vi.fn(async ()=>'firebase-test')
  const {default: App} = await import('../src/App')
  const requests: string[] = []
  const accounts = [{id:'work',email:'work@example.com',expired:false},{id:'personal',email:'personal@example.com',expired:false}]
  const fetch = vi.fn(async (_url:string, init: RequestInit) => {
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer firebase-test')
    const {action,id} = JSON.parse(String(init.body))
    requests.push(action + (id ? ':' + id : ''))
    if (action === 'list') return Response.json(accounts)
    if (action === 'scan' && id === 'work') return Response.json({error:'expired'},{status:409})
    if (action === 'scan' && id === 'personal') return Response.json({checkedAt:1737311400000,count:12,failed:0,items:[]})
    throw new Error('Unexpected action')
  })
  vi.stubGlobal('fetch',fetch)
  for (let i=0;i<2;i++) {
    const app = render(<App />)
    expect(await screen.findByText(/Inbox 2 · 12 emails checked/)).toBeTruthy()
    expect(await screen.findByText(/Inbox 1 · Access expired/)).toBeTruthy()
    app.unmount()
  }
  expect(requests.filter(action => action === 'scan:personal')).toHaveLength(2)
  expect(requests.filter(action => action === 'scan:work')).toHaveLength(2)
  expect(localStorage.length + sessionStorage.length).toBe(0)
})
