import { useEffect, useRef } from 'react'
import { cero } from '@cero-base/cero/client'
import { useQuery } from '../hooks/use-query'
import { Button } from './ui'

const MEDIA = {
  [cero.STATUS.CONNECTING]: 'connecting',
  [cero.STATUS.CONNECTED]: 'no media',
  [cero.STATUS.RECONNECTING]: 'reconnecting'
}

function Video({ stream, muted = false }) {
  const ref = useRef(null)
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream
  }, [stream])
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      className='w-64 h-48 bg-black rounded object-cover'
    />
  )
}

export function Call({ line, camera, names, onEnd }) {
  const { data: peers } = useQuery(line.peers)
  // each lane as this device's row shows it: what the buttons say
  const { data: audio } = useQuery(line.audio)
  const { data: video } = useQuery(line.video)
  const { data: sharing } = useQuery(line.screen)
  const shared = useRef(null)

  const toggle = (lane, on) => cero.calls.mute(line[lane], on !== false)

  const present = async () => {
    if (sharing === true) {
      await cero.calls.share(line.screen, null)
      for (const track of shared.current?.getTracks() ?? []) track.stop()
      return
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
    const [track] = stream.getVideoTracks()
    // the system's own stop button ends the track
    track.addEventListener('ended', () => cero.calls.share(line.screen, null))
    shared.current = stream
    await cero.calls.share(line.screen, stream)
  }

  return (
    <div className='p-3 border-b border-border flex flex-col gap-2'>
      <div className='flex flex-wrap gap-2'>
        <div className='flex flex-col gap-1'>
          <Video stream={camera} muted />
          <span className='text-xs text-muted'>you</span>
        </div>
        {peers.map((peer) => (
          <div key={peer.id} className='flex flex-col gap-1'>
            {peer.stream ? (
              <Video stream={peer.stream} />
            ) : (
              <div className='w-64 h-48 bg-card rounded flex items-center justify-center text-xs text-muted'>
                {MEDIA[peer.status]}
              </div>
            )}
            {peer.screen && <Video stream={peer.screen} />}
            <span className='text-xs text-muted'>
              {names[peer.memberId] || peer.memberId.slice(0, 8)}
              {peer.audio ? '' : ' · muted'}
              {peer.video ? '' : ' · camera off'}
            </span>
          </div>
        ))}
      </div>
      <div className='flex gap-2'>
        <Button onClick={() => toggle('audio', audio)} variant='secondary'>
          {audio === false ? 'Unmute' : 'Mute'}
        </Button>
        <Button onClick={() => toggle('video', video)} variant='secondary'>
          {video === false ? 'Camera on' : 'Camera off'}
        </Button>
        <Button onClick={() => present().catch(() => {})} variant='secondary'>
          {sharing === true ? 'Stop sharing' : 'Share screen'}
        </Button>
        <Button onClick={onEnd} variant='danger'>
          Hang up
        </Button>
        <Button onClick={() => cero.calls.end(line).catch(() => {})} variant='danger'>
          End call
        </Button>
      </div>
    </div>
  )
}
