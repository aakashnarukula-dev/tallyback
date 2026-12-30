import { auth } from '../firebase'
import { Expired, requestOfflineCode, type Connection, type scan } from './client'

export const offlineClientId = String(import.meta.env.VITE_GMAIL_OFFLINE_CLIENT_ID || '')
const endpoint = 'https://asia-south1-tally-back.cloudfunctions.net/gmailSync'
type Saved = {id:string; email:string; expired:boolean}
const messages: Record<string,string> = {
  full: 'Two Gmail accounts are connected. Disconnect one before adding another.',
  already_connected: 'That account is already connected. Choose another account.',
  wrong_account: 'Choose the same Google account to reconnect.',
  no_refresh: 'Google did not grant offline access. Remove TallyBack access in your Google Account and try again.',
  sign_in: 'Sign in to TallyBack again.',
  missing_scope: 'Google did not grant read-only Gmail access.',
}

async function call<T>(uid:string, body:Record<string,unknown>, signal?:AbortSignal):Promise<T> {
  const user = auth?.currentUser
  if (!user || user.uid !== uid) throw new Error(messages.sign_in)
  const token = await user.getIdToken()
  if (auth?.currentUser !== user) throw new Error(messages.sign_in)
  const response = await fetch(endpoint, {
    method:'POST', redirect:'error', cache:'no-store', signal,
    headers:{Authorization:'Bearer ' + token, 'Content-Type':'application/json','X-Requested-With':'XMLHttpRequest'},
    body:JSON.stringify(body),
  })
  const result = await response.json()
  if (auth?.currentUser !== user) throw new Error(messages.sign_in)
  if (!response.ok) {
    if (result.error === 'expired' || result.error === 'disconnected') throw new Expired('Reconnect Gmail from your profile.')
    if (result.error === 'scanning') throw new Busy()
    throw new Error(messages[result.error] || 'Could not reach Gmail sync. Please retry.')
  }
  return result
}

class Busy extends Error {}
const saved = (uid:string, account:Saved):Connection => ({
  email:account.email, token:'', expires:0, savedId:account.id, expired:account.expired, uid,
})
export async function restoreAccounts(uid:string, signal:AbortSignal) {
  return (await call<Saved[]>(uid,{action:'list'},signal)).map(account => saved(uid,account))
}
export async function connectSaved(uid:string, signal:AbortSignal, replace?:string) {
  const code = await requestOfflineCode(offlineClientId)
  signal.throwIfAborted()
  return saved(uid, await call<Saved>(uid,{action:'connect',code,replace},signal))
}
export async function disconnectSaved(account:Connection) {
  return (await call<{revoked:boolean}>(account.uid!,{action:'disconnect',id:account.savedId})).revoked
}
export async function savedImage(account:Connection, message:string, signal:AbortSignal) {
  return (await call<{content:string}>(account.uid!,{action:'image',id:account.savedId,message},signal)).content
}

export async function scanSaved(account:Connection, signal:AbortSignal) {
  for (let attempt=0; ;attempt++) {
    try {
      return await call<Awaited<ReturnType<typeof scan>>>(account.uid!,{action:'scan',id:account.savedId},signal)
    } catch (err) {
      if (!(err instanceof Busy) || attempt >= 48) throw err
      await new Promise<void>((resolve,reject) => {
        const cancel = () => {clearTimeout(timer);reject(signal.reason)}
        const timer = setTimeout(() => {signal.removeEventListener('abort',cancel);resolve()},10000)
        signal.addEventListener('abort',cancel,{once:true})
      })
    }
  }
}
