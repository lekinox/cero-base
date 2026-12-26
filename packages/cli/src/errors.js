export function explain(err) {
  if (err.code === 'BEHIND') return 'Update first: npm install -g @cero-base/cli'
  if (err.code === 'TIMEOUT') return 'Nobody answered. Ask them to keep cero open, then try again.'
  if (err.code === 'INVALID_INVITE') return 'That code is not right'
  if (/could not be locked/.test(err.message)) return 'cero is already open on this computer'
  return err.message
}
