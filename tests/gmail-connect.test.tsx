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

it('requires explicit Gmail access, checks the selected account and forgets it on disconnect', async () => {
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
      options.callback({access_token:'fixture-only',expires_in:3600,scope})
    },
  }))
  vi.stubGlobal('google',{accounts:{oauth2:{initTokenClient,revoke}}})
  const fetch = vi.fn(async (url: string) => {
    if (url.includes('/profile?')) return Response.json({emailAddress:'fixture@example.com'})
    if (url.includes('/messages?')) return Response.json({messages:[{id:'demo'}]})
    return Response.json({
      id:'demo',internalDate:String(Date.now()),payload:{
        mimeType:'text/plain',body:{data:btoa('INR 550 credited from Neha via UPI')},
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
  await user.click(screen.getByText('Disconnect Gmail'))
  await waitFor(()=>expect(screen.queryByText('Gmail suggestions')).toBeNull())
  expect(screen.queryByText('fixture@example.com')).toBeNull()
  expect(revoke).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
