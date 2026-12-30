import { describe, expect, it } from 'vitest'
import { authErrorMessage } from '../src/App'
import { parseIndianMobileNumber } from '../src/data'

describe('Indian mobile numbers', () => {
  it.each(['98765 43210', '+91 (98765) 43210', '919876543210', '09876543210'])(
    'accepts %s as the same mobile number',
    (formatted) => expect(parseIndianMobileNumber(formatted)).toBe('9876543210'),
  )
  it.each(['+1 987 654 3210', '9876543210000', '9876', '9876543210 ext 1'])(
    'rejects %s without truncating it to an account number',
    (formatted) => expect(parseIndianMobileNumber(formatted)).toBe(''),
  )
})

describe('SMS error guidance', () => {
  it('distinguishes provider billing and security errors from network failures', () => {
    expect(authErrorMessage({ code: 'auth/internal-error', message: 'BILLING_NOT_ENABLED' })).toContain('billing')
    expect(authErrorMessage({ code: 'auth/captcha-check-failed' })).toContain('security check')
    expect(authErrorMessage({ code: 'auth/network-request-failed' })).toContain('connection')
  })

  it('tells users to request a new code when their verification session expires', () => {
    expect(authErrorMessage({ code: 'auth/code-expired' })).toContain('Request a new one')
  })
})
