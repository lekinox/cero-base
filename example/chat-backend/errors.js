// An error's message, reason and stack can contain private data.
const messages = new Map([
  ['INVALID', 'Check the information you entered and try again.'],
  ['INVALID_INVITE', 'Check your invitation and try again.'],
  ['EXPIRED', 'This invitation expired. Ask for a new one.'],
  ['DENIED', 'Your request was declined.'],
  ['REFUSED', 'You don’t have permission to do that.'],
  ['TIMEOUT', 'No response yet. Try again later.'],
  ['NOT_WRITABLE', 'This device cannot make changes right now.']
])

export function errorMessage(err, fallback = 'Something went wrong. Try again.') {
  if (err?.code === 'INVALID') {
    if (err.rule === 'phrase') return 'Enter a valid BIP-39 mnemonic to recover your account.'
    if (err.rule === 'last-owner') {
      return 'The last owner cannot leave. Make another member an owner first.'
    }
  }
  return messages.get(err?.code) ?? fallback
}
