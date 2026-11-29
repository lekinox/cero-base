import { useEffect, useRef, useState } from 'react'
import { cero } from '@cero-base/cero/client'
import { useQuery } from '../hooks/use-query'
import { Button } from './ui'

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
  const [off, setOff] = useState({ audio: false, video: false })
  const [screen, setScreen] = useState(null)

  const toggle = (lane) => {
    const verb = off[lane] ? cero.unmute : cero.mute
    setOff({ ...off, [lane]: !off[lane] })
    verb(line[lane])
  }

  const present = async () => {
    if (screen) {
      await cero.unshare(line.screen)
      for (const track of screen.getTracks()) track.stop()
      return setScreen(null)
    }
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: true })
    const [track] = stream.getVideoTracks()
    // the system's own stop button ends the track
    track.addEventListener('ended', () => cero.unshare(line.screen).then(() => setScreen(null)))
    await cero.share(line.screen, stream)
    setScreen(stream)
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
                {peer.connected ? 'no media' : peer.reconnecting ? 'reconnecting' : 'connecting'}
              </div>
            )}
            {peer.screen && <Video stream={peer.screen} />}
            <span className='text-xs text-muted'>
              {names[peer.member] || peer.member.slice(0, 8)}
              {peer.audio ? '' : ' · muted'}
              {peer.video ? '' : ' · camera off'}
            </span>
          </div>
        ))}
      </div>
      <div className='flex gap-2'>
        <Button onClick={() => toggle('audio')} variant='secondary'>
          {off.audio ? 'Unmute' : 'Mute'}
        </Button>
        <Button onClick={() => toggle('video')} variant='secondary'>
          {off.video ? 'Camera on' : 'Camera off'}
        </Button>
        <Button onClick={() => present().catch(() => setScreen(null))} variant='secondary'>
          {screen ? 'Stop sharing' : 'Share screen'}
        </Button>
        <Button onClick={onEnd} variant='danger'>
          Hang up
        </Button>
      </div>
    </div>
  )
}
