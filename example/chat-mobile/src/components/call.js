import { View, Text } from 'react-native'
import { RTCView } from 'react-native-webrtc'
import { cero } from '@cero-base/cero/client'
import { useQuery } from '../hooks/use-query'
import { Button } from './ui'
import { styles, colors } from '../styles'

const MEDIA = {
  [cero.STATUS.CONNECTING]: 'connecting',
  [cero.STATUS.CONNECTED]: 'no media',
  [cero.STATUS.RECONNECTING]: 'reconnecting'
}

const tile = { width: 120, height: 160, borderRadius: 6, backgroundColor: '#000' }

function Tile({ stream, label, mirror = false, status = cero.STATUS.CONNECTING }) {
  return (
    <View style={{ gap: 4, width: tile.width }}>
      {stream ? (
        <RTCView streamURL={stream.toURL()} style={tile} objectFit='cover' mirror={mirror} />
      ) : (
        <View style={[tile, { alignItems: 'center', justifyContent: 'center' }]}>
          <Text style={styles.muted}>{MEDIA[status]}</Text>
        </View>
      )}
      <Text style={styles.muted} numberOfLines={1}>
        {label}
      </Text>
    </View>
  )
}

export function Call({ line, camera, names, onEnd }) {
  const { data: peers } = useQuery(line.peers)
  // each lane as this device's row shows it: what the buttons say
  const { data: audio } = useQuery(line.audio)
  const { data: video } = useQuery(line.video)

  const toggle = (lane, on) => cero.calls.mute(line[lane], on !== false)

  return (
    <View
      style={{
        padding: 12,
        gap: 8,
        backgroundColor: colors.card,
        borderBottomColor: colors.border,
        borderBottomWidth: 1
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Tile stream={camera} label='you' mirror />
        {peers.map((peer) => {
          const name = names[peer.memberId] || peer.memberId.slice(0, 8)
          const flags = `${peer.audio ? '' : ' · muted'}${peer.video ? '' : ' · camera off'}`
          return [
            <Tile key={peer.id} stream={peer.stream} label={name + flags} status={peer.status} />,
            peer.screen && <Tile key={peer.id + '/screen'} stream={peer.screen} label='screen' />
          ]
        })}
      </View>
      <View style={styles.row}>
        <Button
          title={audio === false ? 'Unmute' : 'Mute'}
          onPress={() => toggle('audio', audio)}
          variant='secondary'
        />
        <Button
          title={video === false ? 'Camera on' : 'Camera off'}
          onPress={() => toggle('video', video)}
          variant='secondary'
        />
        <Button title='Hang up' onPress={onEnd} variant='danger' />
        <Button
          title='End call'
          onPress={() => cero.calls.end(line).catch(() => {})}
          variant='danger'
        />
      </View>
    </View>
  )
}
