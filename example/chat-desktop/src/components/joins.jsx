import { cero } from '@cero-base/cero/client'
import { useCero } from '../hooks/use-cero'
import { useQuery } from '../hooks/use-query'
import { Button, Section, Card } from './ui'

const { ASKING, JOINING, DENIED, EXPIRED, REMOVED } = cero.STATUS

const ENDED = {
  [DENIED]: (r) => (r.reason ? `Denied: ${r.reason}` : 'Denied'),
  [EXPIRED]: () => 'The invite expired',
  [REMOVED]: (r) => `Removed by ${r.removedBy?.slice(0, 8)}`
}

function JoinCard({ row, label, action, onAction }) {
  return (
    <Card className='flex items-center gap-2'>
      <div className='flex-1 min-w-0'>
        <div className='font-medium text-sm text-card-foreground'>
          {row.name || `${row.id.slice(0, 12)}...`}
        </div>
        <div className='text-xs text-muted'>{label}</div>
      </div>
      {action && (
        <Button variant='secondary' onClick={onAction}>
          {action}
        </Button>
      )}
    </Card>
  )
}

export function Joins({ seated, onError }) {
  const me = useCero()
  const { data: waiting } = useQuery(me.room, { status: [ASKING, JOINING] })
  const { data: ended } = useQuery(me.room, { status: [DENIED, EXPIRED, REMOVED] })

  return (
    <>
      {waiting.length > 0 && (
        <section aria-label='Waiting'>
          <Section title='Waiting'>
            {waiting.map((r) => (
              <JoinCard
                key={r.id}
                row={r}
                label={r.status === ASKING ? 'Waiting for a member to let you in' : 'Joining'}
                action={seated && r.status === ASKING && 'Cancel'}
                onAction={() => cero.cancel(me, r.invite).catch(onError)}
              />
            ))}
          </Section>
        </section>
      )}
      {ended.length > 0 && (
        <section aria-label='Ended'>
          <Section title='Ended'>
            {ended.map((r) => (
              <JoinCard
                key={r.id}
                row={r}
                label={ENDED[r.status](r)}
                action={seated && 'Dismiss'}
                onAction={() => cero.del(me.room, r.id).catch(onError)}
              />
            ))}
          </Section>
        </section>
      )}
    </>
  )
}
