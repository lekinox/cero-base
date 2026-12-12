const devices = { invite: () => ({ for: 'a device', role: 'owner' }) }

const members = { invite: ({ role = 'member' } = {}) => ({ for: 'a member', role }) }

export { devices, members }
