'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { researchApi } from '@/lib/api/research'
import { QUERY_KEYS } from '@/lib/api/query-client'
import { useToast } from '@/lib/hooks/use-toast'
import { useTranslation } from '@/lib/hooks/use-translation'
import { getApiErrorMessage } from '@/lib/utils/error-handler'
import { ResearchCandidatesResponse } from '@/lib/types/api'

// How often to re-check a search job while it is queued or running. Tests can
// shorten the interval (real timers) via the hook's options.
const DEFAULT_POLL_INTERVAL_MS = 2000

// Command job states that keep the poll alive; anything else is terminal
// (the lifecycle surfaced by GET /api/research/candidates/{job_id}).
const PENDING_JOB_STATUSES = new Set(['new', 'queued', 'running'])

// An import is a background job: the sources only appear once the worker has
// finished, so refresh the sources cache for a short window after queueing.
const IMPORT_REFETCH_DELAYS_MS = [10_000, 25_000]

export interface ResearchSearchInput {
  query: string
  count?: number
  time_range?: string | null
}

export interface UseResearchOptions {
  /** Poll interval for a pending search job (tests use a short one). */
  pollIntervalMs?: number
}

/**
 * Owns the deep-research flow for one notebook: submit a web search, poll
 * the returned job until it finishes, keep the candidate selection, and
 * submit the import of the selected candidates (invalidating the sources
 * cache so the created sources show up).
 */
export function useResearch(notebookId: string, options: UseResearchOptions = {}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t, language } = useTranslation()

  const [jobId, setJobId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [importJobId, setImportJobId] = useState<string | null>(null)

  // Delayed source-cache refetches queued after an import; cleared on unmount.
  const importRefetchTimersRef = useRef<ReturnType<typeof setTimeout>[]>([])
  useEffect(() => {
    const timers = importRefetchTimersRef
    return () => timers.current.forEach((timer) => clearTimeout(timer))
  }, [])

  const refreshSources = useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.sources(notebookId),
      refetchType: 'active',
    })
    queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.sourcesInfinite(notebookId),
      refetchType: 'active',
    })
    queryClient.invalidateQueries({
      queryKey: QUERY_KEYS.sources(),
      refetchType: 'active',
    })
  }, [queryClient, notebookId])

  // Poll the search job while it is pending; stops on a terminal status.
  const candidatesQuery = useQuery({
    queryKey: QUERY_KEYS.researchCandidates(jobId ?? ''),
    queryFn: () => researchApi.candidates(jobId as string),
    enabled: !!jobId,
    staleTime: 0,
    retry: (failureCount, error) => {
      const axiosError = error as { response?: { status?: number } }
      if (axiosError?.response?.status === 404) return false
      return failureCount < 3
    },
    refetchInterval: (query) => {
      const data = query.state.data as ResearchCandidatesResponse | undefined
      if (!data || PENDING_JOB_STATUSES.has(data.status)) {
        return options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS
      }
      return false
    },
  })

  const startSearch = useMutation({
    mutationFn: (input: ResearchSearchInput) =>
      researchApi.search({
        query: input.query,
        notebook_id: notebookId,
        count: input.count,
        language,
        time_range: input.time_range ?? null,
      }),
    onSuccess: (job) => {
      setJobId(job.job_id)
      setSelectedIds([])
    },
    onError: (error: unknown) => {
      toast({
        title: t('common.error'),
        description: getApiErrorMessage(error, (key) => t(key), t('research.searchFailed')),
        variant: 'destructive',
      })
    },
  })

  const importCandidates = useMutation({
    mutationFn: ({ candidate_ids, embed }: { candidate_ids: string[]; embed: boolean }) =>
      researchApi.import({ notebook_id: notebookId, candidate_ids, embed }),
    onSuccess: (job, variables) => {
      setImportJobId(job.job_id)
      setSelectedIds([])
      // Reflect the sources created (later, asynchronously) by the job.
      refreshSources()
      importRefetchTimersRef.current = [
        ...importRefetchTimersRef.current,
        ...IMPORT_REFETCH_DELAYS_MS.map((delay) =>
          setTimeout(() => refreshSources(), delay)
        ),
      ]
      toast({
        title: t('common.success'),
        description: t('research.importQueuedDesc'),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('common.error'),
        description: getApiErrorMessage(error, (key) => t(key), t('research.importFailed')),
        variant: 'destructive',
      })
    },
  })

  const toggleCandidate = useCallback((candidateId: string) => {
    setSelectedIds((prev) =>
      prev.includes(candidateId)
        ? prev.filter((id) => id !== candidateId)
        : [...prev, candidateId]
    )
  }, [])

  /**
   * Batch toggle used by the "select all" checkbox: adds the candidates to
   * the selection when they are not all selected yet, otherwise clears them.
   */
  const toggleMany = useCallback((candidateIds: string[]) => {
    setSelectedIds((prev) => {
      const allSelected = candidateIds.every((id) => prev.includes(id))
      const selectedSet = new Set(prev)
      if (allSelected) {
        candidateIds.forEach((id) => selectedSet.delete(id))
      } else {
        candidateIds.forEach((id) => selectedSet.add(id))
      }
      return [...selectedSet]
    })
  }, [])

  // Clear the whole flow (used when the research dialog closes).
  const reset = useCallback(() => {
    setJobId(null)
    setSelectedIds([])
    setImportJobId(null)
  }, [])

  const data = candidatesQuery.data as ResearchCandidatesResponse | undefined
  // Pending until the job reaches a terminal status, or the polling itself
  // gave up (retries exhausted).
  const isJobPending =
    !!jobId && (data === undefined || PENDING_JOB_STATUSES.has(data.status)) && !candidatesQuery.isError

  return {
    /** Search job id (null until a search has been submitted). */
    jobId,
    /** Candidates of the search job once it has finished. */
    candidates: data?.candidates ?? [],
    /** Command status of the polled search job, or null before one exists. */
    jobStatus: data?.status ?? null,
    /** True from submit until the job reaches a terminal status (or errors out). */
    isPolling: isJobPending,
    /** True while the search submit request itself is in flight. */
    isSubmittingSearch: startSearch.isPending,
    /** True while the import submit request itself is in flight. */
    isImporting: importCandidates.isPending,
    /** Job id of the last queued import, or null. */
    importJobId,
    selectedIds,
    startSearch: startSearch.mutate,
    importCandidates: importCandidates.mutate,
    toggleCandidate,
    toggleMany,
    reset,
  }
}
