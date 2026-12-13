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
  return messages.get(err?.code) ?? fallback
}
