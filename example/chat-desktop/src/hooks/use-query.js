import { useEffect, useState } from 'react'
import { cero } from '@cero-base/cero/client'

export function useQuery(ref, query) {
  const queryKey = query ? JSON.stringify(query) : ''
  const [result, setResult] = useState({ data: [] })
  const [error, setError] = useState(null)

  useEffect(() => {
    if (!ref) return
    const stream = cero.watch(ref, query)
    stream.on('data', setResult)
    stream.on('error', setError)
    return () => stream.destroy()
  }, [ref, queryKey]) // eslint-disable-line react-hooks/exhaustive-deps

  return { ...result, error }
}
