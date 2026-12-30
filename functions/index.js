import { randomUUID } from 'node:crypto'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore, Filter } from 'firebase-admin/firestore'
import { onRequest } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { defineSecret } from 'firebase-functions/params'
import { attachmentContent, get, extract } from '../src/gmail/client.ts'
import { chooseAccount, MailError, publicAccount, requireOwner, seal, unseal } from './private.js'
import { update } from './scan.js'
import { access, exchange, revokeGrant } from './google.js'

initializeApp()
const db = getFirestore()
const auth = getAuth()
const keys = defineSecret('TALLYBACK_GMAIL')
const options = {
  region:'asia-south1', secrets:[keys], timeoutSeconds:480, maxInstances:5,
  serviceAccount:'gmail-runtime@tally-back.iam.gserviceaccount.com',
}
const origin = 'https://tally-back.web.app'
const config = () => JSON.parse(keys.value())
const inboxes = uid => db.collection('gmailPrivate').doc(uid).collection('gmailInboxes')
const read = snap => unseal(config().key, snap.ref.path, snap.get('sealed'))
const write = (ref, data) => seal(config().key, ref.path, data)

async function authenticate(req) {
  const token = req.get('authorization')?.match(/^Bearer (.+)$/)?.[1]
  if (!token) throw new MailError(401,'sign_in')
  const decoded = await auth.verifyIdToken(token, true).catch(() => null)
  if (!decoded) throw new MailError(401,'sign_in')
  const session = await db.collection('authSessions').doc(decoded.uid).get()
  return requireOwner(decoded, session.get('revokedBefore'))
}

async function directory({uid, phone}) {
  const [entries, contacts] = await Promise.all([
    db.collection('ledgerEntries').where(Filter.or(Filter.where('lenderPhone','==',phone),
      Filter.where('borrowerPhone','==',phone))).select('lender','borrower').get(),
    db.collection('users').doc(uid).collection('contacts').select('name','phone').get(),
  ])
  const people = new Map()
  function add(person) {
    if (person?.phone && person.phone !== phone && typeof person.name === 'string') {
      people.set(person.phone, {phone:person.phone, name:person.name})
    }
  }
  entries.forEach(doc => { add(doc.get('lender')); add(doc.get('borrower')) })
  contacts.forEach(doc => add(doc.data()))
  return [...people.values()].sort((a,b) => a.phone.localeCompare(b.phone))
}

async function connect(owner, body) {
  const grant = await exchange(config(), body.code, origin)
  const collection = inboxes(owner.uid)
  return db.runTransaction(async tx => {
    // Serialize even the first concurrent connects into an empty collection.
    await tx.get(collection.parent)
    const accounts = (await tx.get(collection)).docs.map(read)
    if (accounts.some(a => a.phone !== owner.phone)) throw new MailError(403,'owner_changed')
    const existing = chooseAccount(accounts, grant.email, body.replace)
    const ref = collection.doc(existing || randomUUID())
    const createdAt = accounts.find(a => a.id === existing)?.createdAt || Date.now()
    const account = { ...grant, phone:owner.phone, id:ref.id, createdAt }
    tx.set(collection.parent, { changed:Date.now() })
    tx.set(ref, { sealed:write(ref,account), next:0 })
    return publicAccount(account)
  })
}

async function load(owner, id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new MailError(400,'invalid_id')
  const snap = await inboxes(owner.uid).doc(id).get()
  if (!snap.exists) throw new MailError(404,'disconnected')
  const account = read(snap)
  if (account.phone !== owner.phone) throw new MailError(403,'owner_changed')
  return {snap,account}
}

async function image(account, id) {
  if (!account.keys?.includes(id)) throw new MailError(404,'no_image')
  const connection = await access(config(),account)
  const signal = AbortSignal.timeout(30000)
  const message = await get(connection.token,'messages/'+encodeURIComponent(id)+'?format=full',signal)
  const item = extract(message)
  if (!item?.attachment) throw new MailError(404,'no_image')
  return {content:await attachmentContent(connection,{...item,id},signal)}
}

async function run(owner, body) {
  if (body.action === 'list') {
    const docs = await inboxes(owner.uid).get()
    return docs.docs.map(read).filter(a => a.phone === owner.phone).map(publicAccount).sort((a,b)=>a.createdAt-b.createdAt)
  }
  if (body.action === 'connect') return connect(owner,body)
  const {snap,account} = await load(owner,body.id)
  if (body.action === 'disconnect') {
    await snap.ref.delete({lastUpdateTime:snap.updateTime})
    return {revoked:await revokeGrant(account.refresh)}
  }
  if (body.action === 'image') return image(account,body.message)
  if (body.action === 'scan') return update(owner,snap,account,config(),directory)
  throw new MailError(400,'invalid_action')
}

// No allUsers IAM binding. This HTTP service accepts browser traffic via
// Cloud Run's invoker setting and authenticates every action with Firebase.
export const gmailSync = onRequest({...options, cors:origin, invoker:'private'},async (req,res) => {
  res.set('Cache-Control','private, no-store')
  if (req.method !== 'POST' || req.get('origin') !== origin || req.get('x-requested-with') !== 'XMLHttpRequest' ||
      !req.is('application/json')) return res.status(403).json({error:'invalid_request'})
  try {
    const owner = await authenticate(req)
    res.json(await run(owner, req.body))
  } catch (error) {
    if (error instanceof MailError) return res.status(error.status).json({error:error.message})
    res.status(503).json({error:'retry'})
  }
})

export const gmailSchedule = onSchedule({...options, schedule:'every 15 minutes', maxInstances:1},async () => {
  const due = await db.collectionGroup('gmailInboxes').where('next','<=',Date.now()).orderBy('next').limit(100).get()
  const queue = [...due.docs]
  const deadline = Date.now()+30000
  async function worker() {
    while (queue.length && Date.now() < deadline) {
      const snap = queue.shift()
      try {
        const uid = snap.ref.parent.parent.id
        const account = read(snap)
        const user = await auth.getUser(uid).catch(e => {
          if (e.code === 'auth/user-not-found') return null
          throw e
        })
        if (!user || user.disabled || user.phoneNumber !== account.phone) {
          await snap.ref.delete({ lastUpdateTime:snap.updateTime })
          await revokeGrant(account.refresh)
          continue
        }
        await update({uid,phone:user.phoneNumber},snap,account,config(),directory)
      } catch (error) {
        if (!(error instanceof MailError)) console.warn('Gmail scan deferred')
      }
    }
  }
  await Promise.all(Array.from({length:5}, worker))
})
