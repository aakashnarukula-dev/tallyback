import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'

// Bind each payload to the owner and inbox. Never return a token to the app.
export function seal(key, path, value) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), nonce)
  cipher.setAAD(Buffer.from(path))
  const compressed = deflateRawSync(JSON.stringify(value))
  return Buffer.concat([nonce, cipher.update(compressed), cipher.final(), cipher.getAuthTag()])
}
export function unseal(key, path, data) {
  const decipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64'), data.subarray(0,12))
  decipher.setAAD(Buffer.from(path))
  decipher.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([decipher.update(data.subarray(12,-16)), decipher.final()])
  return JSON.parse(inflateRawSync(plain).toString())
}

export function chooseAccount(accounts, email, replace) {
  const same = accounts.find(account => account.email === email)
  if (replace && same?.id !== replace) throw new MailError(409, 'wrong_account')
  if (same && !same.expired && !replace) throw new MailError(409, 'already_connected')
  if (!same && accounts.length >= 2) throw new MailError(409, 'full')
  return same?.id
}

export class MailError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function publicAccount({ id, email, expired, createdAt }) {
  return { id, email, expired: Boolean(expired), createdAt }
}

export function requireOwner(token, cutoff) {
  const phone = token.phone_number || token.verifiedPhone
  if (!token.uid || !/^\+91\d{10}$/.test(phone) || !(token.auth_time > (cutoff || 0))) {
    throw new MailError(401, 'sign_in')
  }
  return { uid: token.uid, phone }
}
