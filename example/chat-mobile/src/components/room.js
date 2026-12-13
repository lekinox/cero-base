import { errorMessage } from 'chat-backend/errors'
import { useState, useEffect, useRef } from 'react'
import { View, Text, ScrollView, Alert, KeyboardAvoidingView } from 'react-native'
import { mediaDevices } from 'react-native-webrtc'
import { cero } from 'chat-backend/client'
import { useCero, useRoom } from '../hooks/use-cero'
import { useQuery } from '../hooks/use-query'
import { Button, Input } from './ui'
import { Toast } from './toast'
import { Call } from './call'
import { useToast } from '../hooks/use-toast'
import { styles, colors } from '../styles'

function MessageGroup({ messages, mine, sender }) {
  return (
    <View style={{ alignItems: mine ? 'flex-end' : 'flex-start', gap: 2, marginBottom: 4 }}>
      {!mine && (
        <Text style={{ fontSize: 11, color: colors.accent, marginBottom: 2 }}>{sender}</Text>
      )}
      {messages.map((m) => (
        <View
          key={m.id}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 8,
            backgroundColor: mine ? colors.primary : colors.card
          }}
        >
          <Text style={{ color: mine ? '#fff' : colors.text, fontSize: 14 }}>{m.text}</Text>
        </View>
      ))}
    </View>
  )
}

function Rename({ name, onSave, onCancel }) {
  const [value, setValue] = useState(name)
  const save = () => value.trim() && onSave(value.trim())

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Input
        style={{ flex: 1 }}
        placeholder='New name'
        value={value}
        onChangeText={setValue}
        onSubmitEditing={save}
      />
      <Button title='Save' onPress={save} disabled={!value.trim()} />
      <Button title='Cancel' onPress={onCancel} variant='ghost' />
    </View>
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
  const { data: row } = useQuery(me.room, room.id)
  const { data: status } = useQuery(room.status)
  const toast = useToast()
  const [text, setText] = useState('')
  const [invite, setInvite] = useState('')
  const [open, setOpen] = useState(false)
  const [naming, setNaming] = useState(false)
  const [call, setCall] = useState(null)
  const scroller = useRef(null)

  // leaving the room leaves its call, and a person decides that: going back asks first
  useEffect(
    () => () => {
      if (call) cero.calls.leave(call.line).catch(() => {})
    },
    [call]
  )
  const back = () => {
    if (!call) return onClose()
    const stay = { text: 'Stay', style: 'cancel' }
    Alert.alert('Leave the call?', '', [stay, { text: 'Leave', onPress: onClose }])
  }

  useEffect(() => {
    scroller.current?.scrollToEnd({ animated: true })
  }, [messages])

  const sorted = [...messages].sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
  const groups = groupMessages(sorted, me.id)

  const send = async () => {
    const t = text.trim()
    if (!t) return
    setText('')
    await cero.put(room.messages, { text: t })
  }

  const names = Object.fromEntries(members.map((m) => [m.id, m.name]))
  useEffect(() => {
    if (join) dial().catch((err) => toast.show(errorMessage(err)))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const dial = async () => {
    // a simulator has no camera: the call goes on with the microphone alone
    const camera = await mediaDevices
      .getUserMedia({ audio: true, video: true })
      .catch(() => mediaDevices.getUserMedia({ audio: true }))
    const line = await cero.calls.dial(room, { stream: camera })
    // an end, a leave or the last one out closes the line
    line.signal.addEventListener('abort', () => {
      for (const track of camera.getTracks()) track.stop()
      setCall(null)
    })
    setCall({ line, camera })
  }

  const canRemove = status.role === 'owner' || status.role === 'admin'
  const remove = (id) => cero.del(room.members, id).catch((err) => toast.show(errorMessage(err)))
  const rename = (name) =>
    cero.set(room.profile, { name }).then(
      () => setNaming(false),
      (err) => toast.show(errorMessage(err))
    )

  return (
    <KeyboardAvoidingView behavior='padding' style={{ flex: 1, backgroundColor: colors.bg }}>
      <View
        style={{
          ...styles.row,
          flexWrap: 'wrap',
          paddingHorizontal: 12,
          paddingVertical: 8,
          paddingTop: 48,
          backgroundColor: colors.card,
          borderBottomColor: colors.border,
          borderBottomWidth: 1
        }}
      >
        <Button title='←' onPress={back} variant='ghost' />
        <Text style={[styles.text, { flexShrink: 1 }]} numberOfLines={1}>
          {row?.name || 'Unnamed'}
        </Text>
        {status.writable && (
          <Button title='Rename' onPress={() => setNaming(true)} variant='ghost' />
        )}
        <Button
          title={`${members.length} members`}
          onPress={() => setOpen(!open)}
          variant='ghost'
        />
        {status.writable && !call && (
          <Button
            title='Call'
            onPress={() => dial().catch((err) => toast.show(errorMessage(err)))}
            variant='ghost'
          />
        )}
        {invite ? (
          <Text style={[styles.muted, { fontFamily: 'monospace' }]} numberOfLines={1}>
            {invite.slice(0, 16)}...
          </Text>
        ) : (
          <Button title='Invite' onPress={() => cero.invite(room).then(setInvite)} />
        )}
      </View>

      {naming && (
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            backgroundColor: colors.card,
            borderBottomColor: colors.border,
            borderBottomWidth: 1
          }}
        >
          <Rename name={row?.name || ''} onSave={rename} onCancel={() => setNaming(false)} />
        </View>
      )}

      {open && (
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            gap: 4,
            backgroundColor: colors.card,
            borderBottomColor: colors.border,
            borderBottomWidth: 1
          }}
        >
          {members.map((m) => (
            <View key={m.id} style={styles.row}>
              <Text style={[styles.text, { flex: 1 }]}>{m.name || m.id.slice(0, 8)}</Text>
              {canRemove && m.id !== me.id && (
                <Button title='Remove' onPress={() => remove(m.id)} variant='danger' />
              )}
            </View>
          ))}
        </View>
      )}

      {call && (
        <Call
          line={call.line}
          camera={call.camera}
          names={names}
          onEnd={() => cero.calls.leave(call.line).catch((err) => toast.show(errorMessage(err)))}
        />
      )}

      <ScrollView ref={scroller} style={{ flex: 1 }} contentContainerStyle={{ padding: 12 }}>
        {groups.map((g, i) => (
          <MessageGroup
            key={i}
            messages={g.messages}
            mine={g.mine}
            sender={
              members.find((x) => x.id === g.memberId)?.name || g.memberId?.slice(0, 8) || 'Unknown'
            }
          />
        ))}
      </ScrollView>

      <View
        style={{
          flexDirection: 'row',
          gap: 8,
          padding: 12,
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          borderTopWidth: 1
        }}
      >
        <Input
          style={{ flex: 1 }}
          placeholder='Message...'
          value={text}
          onChangeText={setText}
          onSubmitEditing={send}
        />
        <Button title='Send' onPress={send} />
      </View>
      <Toast message={toast.message} />
    </KeyboardAvoidingView>
  )
}
