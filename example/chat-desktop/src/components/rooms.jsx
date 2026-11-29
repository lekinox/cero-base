import { useState } from 'react'
import { cero } from '@cero-base/cero/client'
import { useCero } from '../hooks/use-cero'
import { useQuery } from '../hooks/use-query'
import { Button, Input, Section, Card, Page } from './ui'
import { Avatar } from './avatar'
import { Joins } from './joins'
import { Toast } from './toast'
import { useToast } from '../hooks/use-toast'
import { useSeated } from '../hooks/use-seated'

export function Rooms({ onOpen, onSettings }) {
  const me = useCero()
  const { data: rooms } = useQuery(me.room)
  const { data: profile } = useQuery(me.profile)
  // the rooms this device still holds a seat in on a call: after a crash, the ones to ask about
  const { data: lines } = useQuery(me.local.lines)
  const userName = profile?.name || me.id?.slice(0, 8)
  const [name, setName] = useState('')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const toast = useToast()
  const seated = useSeated()
  const fail = (err) => toast.show(err.message)

  // the seat a crash left on a call: the person leaves it, never the app
  const leave = async ({ id }) => {
    const room = await cero.open(me.room, { id })
    await cero.call(room.callLeave)
    await cero.close(room)
  }

  const create = async () => {
    setBusy(true)
    try {
      const room = await cero.open(me.room, { name: name.trim() })
      setName('')
      onOpen(room.id)
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const join = async () => {
    setBusy(true)
    try {
      const room = await cero.open(me.room, { invite: invite.trim() })
      setInvite('')
      onOpen(room.id)
    } catch (err) {
      // the join goes on: the room shows up in the list once a member lets you in
      if (err.code === 'TIMEOUT') setInvite('')
      setError(
        err.code === 'TIMEOUT'
          ? 'No member has answered yet. The room will appear here once someone lets you in.'
          : err.reason
            ? `Denied: ${err.reason}`
            : err.message || 'Failed to join room'
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <Page>
      <div className='flex items-center justify-between'>
        <h1 className='text-xl font-bold text-accent'>Cero Chat</h1>
        <button
          onClick={onSettings}
          className='flex items-center gap-2 px-2 py-1 bg-card hover:bg-card/80 border border-border rounded-full'
        >
          <Avatar name={userName} src={profile?.avatar?.url} />
          <span className='text-xs text-muted pr-1'>{userName}</span>
        </button>
      </div>

      {lines.map((left) => (
        <div
          key={left.id}
          className='p-2 bg-card border border-border rounded text-xs flex items-center gap-2'
        >
          <span className='flex-1'>You have an ongoing call in {left.name || 'a room'}</span>
          <Button onClick={() => onOpen(left.id, true)}>Join call</Button>
          <Button onClick={() => leave(left).catch(fail)} variant='secondary'>
            Leave call
          </Button>
        </div>
      ))}

      {error && (
        <div className='p-2 bg-error/10 border border-error/30 rounded text-xs text-error'>
          {error}
        </div>
      )}

      <div className='flex gap-2'>
        <Input
          className='flex-1'
          placeholder='Room name'
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button onClick={create} disabled={!seated || !name.trim() || busy}>
          {busy ? 'Creating...' : 'New'}
        </Button>
      </div>

      <div className='flex gap-2'>
        <Input
          className='flex-1'
          placeholder='Invite code'
          value={invite}
          onChange={(e) => setInvite(e.target.value)}
        />
        <Button onClick={join} disabled={!seated || !invite || busy}>
          {busy ? 'Joining...' : 'Join'}
        </Button>
      </div>

      <Joins seated={seated} onError={fail} />

      {rooms.length > 0 && (
        <section aria-label='Rooms'>
          <Section title='Rooms'>
            {rooms.map((r) => (
              <Card key={r.id} onClick={() => onOpen(r.id)} className='text-left'>
                <div className='font-medium text-sm text-card-foreground'>
                  {r.name || 'Unnamed'}
                </div>
                <div className='text-xs text-muted font-mono'>{r.id.slice(0, 12)}...</div>
              </Card>
            ))}
          </Section>
        </section>
      )}
      <Toast message={toast.message} />
    </Page>
  )
}
