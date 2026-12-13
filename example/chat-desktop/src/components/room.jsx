import { errorMessage } from 'chat-backend/errors'
import { useState, useEffect, useRef } from 'react'
import { cero } from 'chat-backend/client'
import { useCero, useRoom } from '../hooks/use-cero'
import { useQuery } from '../hooks/use-query'
import { Button, Input } from './ui'
import { Avatar } from './avatar'
import { Toast } from './toast'
import { People } from './people'
import { Call } from './call'
import { useToast } from '../hooks/use-toast'
import { useSeated } from '../hooks/use-seated'

function MessageGroup({ messages, mine, sender, avatar }) {
  return (
    <div className={mine ? 'text-right' : ''}>
      {!mine && (
        <div className='flex items-center gap-1 mb-0.5'>
          <Avatar name={sender} src={avatar} size={16} />
          <span className='text-xs text-accent'>{sender}</span>
        </div>
      )}
      <div className={`flex flex-col gap-0.5 ${mine ? 'items-end' : 'items-start'}`}>
        {messages.map((m) => (
          <div
            key={m.id}
            className={`px-3 py-1.5 rounded-lg text-sm ${mine ? 'bg-primary text-primary-foreground' : 'bg-card text-card-foreground'}`}
          >
            {m.text}
          </div>
        ))}
      </div>
    </div>
  )
}

function ChatInput({ onSend, disabled }) {
  const [text, setText] = useState('')

  const submit = () => {
    if (!text.trim()) return
    onSend(text)
    setText('')
  }

  return (
    <div className='p-3 bg-card border-t border-border flex gap-2'>
      <Input
        className='flex-1'
        placeholder='Message...'
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && !disabled && submit()}
      />
      <Button onClick={submit} disabled={disabled}>
        Send
      </Button>
    </div>
  )
}

function Rename({ name, onSave, onCancel }) {
  const [value, setValue] = useState(name)
  const save = () => value.trim() && onSave(value.trim())

  return (
    <div className='flex items-center gap-2'>
      <Input
        placeholder='New name'
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
      <Button onClick={save} disabled={!value.trim()}>
        Save
      </Button>
      <Button onClick={onCancel} variant='ghost'>
        Cancel
      </Button>
    </div>
  )
}

function groupMessages(messages, myId) {
  const groups = []
  for (const m of messages) {
    const last = groups[groups.length - 1]
    if (last && m.createdBy && last.memberId === m.createdBy) {
      last.messages.push(m)
    } else {
      groups.push({ memberId: m.createdBy, mine: m.createdBy === myId, messages: [m] })
    }
  }
  return groups
}

export function Room({ join, onClose }) {
  const me = useCero()
  const room = useRoom()
  const { data: messages } = useQuery(room.messages)
  const { data: members } = useQuery(room.members)
  const { data: files } = useQuery(room.files)
  const { data: row } = useQuery(me.room, room.id)
  const { data: status } = useQuery(room.status)
  const toast = useToast()
  const seated = useSeated()
  const [invite, setInvite] = useState('')
  const [open, setOpen] = useState(false)
  const [naming, setNaming] = useState(false)
  const [call, setCall] = useState(null)
  const ref = useRef(null)

  // leaving the room leaves its call, and a person decides that: going back asks first
  useEffect(() => () => call && cero.calls.leave(call.line).catch(() => {}), [call])
  const back = () => (!call || window.confirm('Leave the call?')) && onClose()

  useEffect(() => {
    ref.current?.scrollTo(0, ref.current.scrollHeight)
  }, [messages])

  const sorted = [...messages].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
  const groups = groupMessages(sorted, me.id)
  const fail = (err) => toast.show(errorMessage(err))
  // a member row holds its avatar as the id of a file in the room
  const avatar = (member) => files.find((f) => f.id === member?.avatar)?.url
  const send = (text) => cero.put(room.messages, { text }).catch(fail)
  const rename = (name) => cero.set(room.profile, { name }).then(() => setNaming(false), fail)
  const names = Object.fromEntries(members.map((m) => [m.id, m.name]))

  useEffect(() => {
    if (join) dial().catch(fail)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const dial = async () => {
    const camera = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
    const line = await cero.calls.dial(room, { stream: camera })
    // an end, a leave or the last one out closes the line
    line.signal.addEventListener('abort', () => {
      for (const track of camera.getTracks()) track.stop()
      setCall(null)
    })
    setCall({ line, camera })
  }

  return (
    <div className='h-screen flex flex-col'>
      <div className='px-3 py-2 bg-card border-b border-border flex items-center gap-3 text-xs'>
        <Button onClick={back} variant='ghost'>
          ←
        </Button>
        {naming ? (
          <Rename name={row?.name || ''} onSave={rename} onCancel={() => setNaming(false)} />
        ) : (
          <span className='font-medium text-card-foreground'>{row?.name || 'Unnamed'}</span>
        )}
        {status.writable && !naming && (
          <Button onClick={() => setNaming(true)} variant='ghost'>
            Rename
          </Button>
        )}
        <Button onClick={() => setOpen(!open)} variant='ghost'>
          {members.length} members
        </Button>
        <div className='flex-1' />
        {seated &&
          (invite ? (
            <div className='flex items-center gap-2'>
              <span className='font-mono text-muted max-w-48 truncate'>{invite}</span>
              <Button
                onClick={() => {
                  navigator.clipboard.writeText(invite)
                  toast.show('Copied to clipboard')
                }}
                variant='ghost'
                className='text-accent'
              >
                Copy
              </Button>
            </div>
          ) : (
            <Button onClick={() => cero.invite(room).then(setInvite, fail)}>Invite</Button>
          ))}
        {seated && !call && (
          <Button onClick={() => dial().catch(fail)} variant='ghost'>
            Call
          </Button>
        )}
        {seated && (
          <Button onClick={() => cero.leave(room).then(onClose, fail)} variant='ghost'>
            Leave
          </Button>
        )}
      </div>
      {status.role === 'reader' && (
        <div className='px-3 py-2 border-b border-border text-xs text-muted'>
          Read only: readers cannot write here
        </div>
      )}
      {open && <People seated={seated} onError={fail} avatar={avatar} />}
      {call && (
        <Call
          line={call.line}
          camera={call.camera}
          names={names}
          onEnd={() => cero.calls.leave(call.line).catch(fail)}
        />
      )}

      <div ref={ref} className='flex-1 overflow-y-auto p-3 space-y-2'>
        {groups.map((g, i) => {
          const author = members.find((x) => x.id === g.memberId)
          return (
            <MessageGroup
              key={i}
              messages={g.messages}
              mine={g.mine}
              sender={author?.name || g.memberId?.slice(0, 8) || 'Unknown'}
              avatar={avatar(author)}
            />
          )
        })}
      </div>

      <ChatInput onSend={send} disabled={!seated} />
      <Toast message={toast.message} />
    </div>
  )
}
