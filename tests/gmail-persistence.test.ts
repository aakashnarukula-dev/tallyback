// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { chooseAccount, publicAccount, requireOwner, seal, unseal } from '../functions/private.js'
import { access, exchange, revokeGrant } from '../functions/google.js'
import { mailTime } from '../src/gmail/client'

afterEach(() => vi.unstubAllGlobals())

it('binds encrypted grants to one UID and inbox and never serializes credentials to the UI', () => {
  const key = randomBytes(32).toString('base64')
  const grant = {id:'i',email:'test@example.com',refresh:'fixture',cache:['private'],createdAt:1}
  const blob = seal(key,'users/a/inbox/i',grant)
  expect(unseal(key,'users/a/inbox/i',blob)).toEqual(grant)
  expect(()=>unseal(key,'users/b/inbox/i',blob)).toThrow()
  expect(()=>unseal(key,'users/a/inbox/j',blob)).toThrow()
  expect(publicAccount(grant)).toEqual({id:'i',email:grant.email,expired:false,createdAt:1})
})
it('checks the verified identity, session and two-account limit', () => {
  const token = { uid:'u',auth_time:100,phone_number:'+919000000001' }
  expect(requireOwner(token,99)).toEqual({uid:'u',phone:token.phone_number})
  expect(()=>requireOwner(token,100)).toThrow()
  expect(()=>requireOwner({...token,phone_number:''},0)).toThrow()
  const accounts = [{id:'1',email:'first'},{id:'2',email:'second',expired:true}]
  expect(()=>chooseAccount(accounts,'first')).toThrow('already_connected')
  expect(()=>chooseAccount(accounts,'third')).toThrow('full')
  expect(()=>chooseAccount(accounts,'first','2')).toThrow('wrong_account')
  expect(chooseAccount(accounts,'second','2')).toBe('2')
})
it('exchanges a read-only code, renews unattended, and revokes only the selected grant', async () => {
  const config = { id:'fixture', secret:'fake' }
  const scope = 'https://www.googleapis.com/auth/gmail.readonly'
  const post = vi.fn()
    .mockResolvedValueOnce(Response.json({access_token:'one',refresh_token:'renew',scope}))
    .mockResolvedValueOnce(Response.json({emailAddress:'Test@example.com'}))
    .mockResolvedValueOnce(Response.json({access_token:'two',expires_in:3600,scope}))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({error:'invalid_grant'},{status:400}))
  vi.stubGlobal('fetch',post)
  const account = await exchange(config,'code','https://tally-back.web.app')
  expect(account.email).toBe('test@example.com')
  expect((await access(config,account)).token).toBe('two')
  expect(post.mock.calls[2][1].body.get('grant_type')).toBe('refresh_token')
  expect(await revokeGrant(account.refresh)).toBe(true)
  expect(post.mock.calls[3][1].body.get('token')).toBe('renew')
  await expect(access(config,account)).rejects.toThrow('expired')
})
it('renders receipt dates and times in IST across the UTC date boundary', () => {
  expect(mailTime(Date.parse('2026-12-30T12:30:00Z'))).toMatch(/30 Dec 2026.*6:00 PM IST/)
  expect(mailTime(Date.parse('2026-12-30T18:40:00Z'))).toMatch(/31 Dec 2026.*12:10 AM IST/)
})

it('reuses the scan cache, respects a running lease, and drops results after a disconnect', async () => {
  const {update} = await import('../functions/scan.js')
  const config = {id:'client',secret:'fake',key:randomBytes(32).toString('base64')}
  const owner = {uid:'fixture',phone:'+919000000001'}
  const directory = async () => [{name:'Neha',phone:'+919000000002'}]
  let version = 1
  let data:Record<string,unknown> = {}
  const ref = {path:'fixture/inbox',update:vi.fn(async (fields,precondition)=>{
    if (precondition.lastUpdateTime !== version) throw new Error('stale')
    data = {...data,...fields}
    return {writeTime:++version}
  })}
  const snap = () => ({ref,updateTime:version,get:(key:string)=>data[key]})
  const grant = {email:'fixture@example.com',refresh:'fake'}
  const fetch = vi.fn(async (url:string)=>{
    if (url.includes('/token')) return Response.json({access_token:'one',expires_in:3600})
    if (url.includes('messages?')) return Response.json({messages:[{id:'m'}]})
    return Response.json({internalDate:String(Date.now()),payload:{
      headers:[{name:'From',value:'alerts@icicibank.com'},{name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=icicibank.com'}],
      mimeType:'text/plain',body:{data:btoa('INR 400 credited from Neha via UPI')},
    }})
  })
  vi.stubGlobal('fetch',fetch)
  const result = await update(owner,snap(),grant,config,directory)
  expect(result.items[0].amount).toBe(400)
  const saved = unseal(config.key,ref.path,data.sealed)
  expect(JSON.stringify(saved)).not.toContain('credited from Neha')
  expect((await update(owner,snap(),saved,config,directory)).items).toEqual(result.items)
  expect(fetch).toHaveBeenCalledTimes(3)
  data.leaseUntil = Date.now()+10000
  await expect(update(owner,snap(),saved,config,directory)).rejects.toThrow('scanning')
  data.leaseUntil = 0
  saved.results.checkedAt = 0
  const previous = data.sealed
  await expect(update(owner,snap(),saved,config,async()=>{ version++;return directory() })).rejects.toThrow('retry')
  expect(data.sealed).toBe(previous)
})
