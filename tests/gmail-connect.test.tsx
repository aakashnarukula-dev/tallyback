import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../src/gmail/decisions', () => ({
  watchDecisions: (_uid: string, update: (decisions: Map<string,string>)=>void) => {
    update(new Map())
    return () => {}
  },
}))

afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('requires explicit Gmail access, checks the selected account and forgets it on disconnect', async () => {
  vi.stubEnv('VITE_GMAIL_CLIENT_ID','fixture.apps.googleusercontent.com')
  const { default: Panel } = await import('../src/gmail/GmailPanel')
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
  const onSave = vi.fn()
  render(<Panel uid="fixture" owner={{name:'Owner',phone:'+919000000001'}} entries={[]} contacts={[{name:'Neha',phone:'+919000000002'}]} payments={[]} onSave={onSave} />)
  await user.click(screen.getByText('Gmail suggestions'))
  const connect = await screen.findByText('Connect Gmail')
  expect(fetch).not.toHaveBeenCalled()
  await user.click(connect)
  expect(initTokenClient).toHaveBeenCalledWith(expect.objectContaining({scope,include_granted_scopes:false}))
  expect(request).toHaveBeenCalledWith({prompt:'select_account'})
  expect(await screen.findByText('fixture@example.com')).toBeTruthy()
  expect(await screen.findByText('Neha')).toBeTruthy()
  expect(onSave).not.toHaveBeenCalled()
  await user.click(screen.getByText('Disconnect'))
  await waitFor(()=>expect(screen.queryByText('Neha')).toBeNull())
  expect(screen.queryByText('fixture@example.com')).toBeNull()
  expect(revoke).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  expect(sessionStorage.length).toBe(0)
})
