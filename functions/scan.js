import { digest, Expired, scan } from '../src/gmail/client.ts'
import { MailError, publicAccount, seal } from './private.js'
import { access } from './google.js'

const interval = 15 * 60 * 1000

// Keep only minimal matches and the message IDs already processed. Never
// cache a body, attachment, bank reference, Google access token or raw mail.
export async function update(owner, snap, account, config, directory) {
  if (account.expired) throw new MailError(409,'expired')
  const now = Date.now()
  if (snap.get('leaseUntil') > now) throw new MailError(409,'scanning')
  if (account.results && now - account.results.checkedAt < 60000) {
    const cached = new Map(account.cache)
    return {...account.results,items:account.keys.map(id=>cached.get(id)).filter(Boolean)}
  }
  const ref = snap.ref
  const lock = await ref.update({ leaseUntil:now + 455000 }, {lastUpdateTime:snap.updateTime})
    .catch(() => { throw new MailError(409,'scanning') })
  // A disconnect or reauthorization supersedes this job, even mid-scan.
  const commit = data => ref.update({ ...data, leaseUntil:0 }, {lastUpdateTime:lock.writeTime})
  try {
    const connection = await access(config,account)
    const contacts = await directory(owner)
    const version = await digest(JSON.stringify(contacts))
    const cache = new Map(account.version === version ? account.cache : [])
    const results = await scan(connection, owner.uid, contacts, AbortSignal.timeout(395000), cache)
    for (const item of cache.values()) {
      if (item?.attachment) item.attachment = {mimeType:item.attachment.mimeType}
      if (item?.candidates.length > 10) item.candidates = item.candidates.slice(0,10)
    }
    const {items, ...metadata} = results
    account.version = version
    account.cache = [...cache]
    account.results = metadata
    account.keys = items.map(item => item.id)
    await commit({sealed:seal(config.key,ref.path,account), next:now + interval - 60000})
    return results
  } catch (error) {
    if (error instanceof Expired || error.message === 'expired' || error.message === 'missing_scope') {
      const expired = {...publicAccount(account), phone:owner.phone, expired:true}
      await commit({sealed:seal(config.key,ref.path,expired),next:null})
      throw new MailError(409,'expired')
    }
    if (account.cache?.some(([,item]) => item && item.receivedAt < now - 30 * 86400000)) {
      delete account.cache
      delete account.results
      delete account.keys
    }
    await commit({sealed:seal(config.key,ref.path,account),next:now + interval - 60000}).catch(() => {})
    throw new MailError(503,'retry')
  }
}
