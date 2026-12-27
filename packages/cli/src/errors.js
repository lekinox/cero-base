export function isLocked(err) {
  return /could not be locked/.test(err.message)
}

export function explain(err) {
  if (err.code === 'BEHIND') return 'Update first: npm install -g @cero-base/cli'
  if (err.code === 'TIMEOUT') return 'Nobody answered. Ask them to keep cero open, then try again.'
  if (err.code === 'INVALID_INVITE') return 'That code is not right'
  if (isLocked(err)) return 'cero is already open on this computer'
  if (err.code === 'ENOSPC' || /ENOSPC|no space left/i.test(err.message)) return 'Your disk is full'
  return err.message || err.code || 'Something went wrong. Try again'
}
