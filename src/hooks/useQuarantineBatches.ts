import { useCallback, useEffect, useState } from 'react'
import { api } from '../lib/ipc'
import { errorText } from '../lib/utils'
import type { QuarantineBatch } from '../types'

/** 历史隔离批次；刷新失败时保留上一次的列表。 */
export function useQuarantineBatches() {
  const [batches, setBatches] = useState<QuarantineBatch[]>()
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    try {
      setBatches(await api.quarantineBatches())
      setError('')
    } catch (err) {
      setError(errorText(err))
    }
  }, [])
  useEffect(() => void reload(), [reload])
  return { batches, error, reload }
}
