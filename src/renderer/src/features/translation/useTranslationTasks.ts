import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { DocumentRecord, TranslationSettings } from '../../../../shared/contracts'
import { isTranslationEngineConfigured } from './auto-translate'
import { TaskScheduler, type TaskRun } from './task-scheduler'
import type { useBatchTranslation } from './useBatchTranslation'
import type { TranslationActions } from './translation-jobs'

export function useTranslationTasks(
  documents: readonly DocumentRecord[] | null,
  settings: TranslationSettings | null,
  actions: TranslationActions,
  batch: ReturnType<typeof useBatchTranslation>
) {
  const [open, setOpen] = useState(false)
  const [scheduler] = useState(() => new TaskScheduler({
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value)
  }, actions.cancel))
  const snapshot = useSyncExternalStore(scheduler.subscribe, scheduler.snapshot)
  const configured = isTranslationEngineConfigured(settings)
  const language = configured ? settings?.targetLanguage ?? '' : ''
  const execute = useCallback((task: TaskRun) =>
    batch(1, { task, skipReferences: task.skipReferences }), [batch])

  const settingsSignal = actions.jobs.settingsSignal
  useEffect(() => {
    // 引擎、词库或凭据改变时，尚未开始的文献也要暂停，等待用户重新确认。
    settingsSignal.addEventListener('abort', scheduler.pauseAll)
    return () => {
      settingsSignal.removeEventListener('abort', scheduler.pauseAll)
      scheduler.pauseAll()
    }
  }, [scheduler, settingsSignal])
  useEffect(() => {
    scheduler.configure(documents, language, execute)
  }, [scheduler, documents, language, execute])
  const outstanding = useMemo(() =>
    new Set(snapshot.tasks.filter(t => t.status !== 'completed').map(t => t.documentId)), [snapshot.tasks])

  return { ...snapshot, configured, language, scheduler, outstanding, open, setOpen }
}
