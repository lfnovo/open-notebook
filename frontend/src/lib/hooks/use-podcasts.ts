import { useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { podcastsApi, EpisodeProfileInput, SpeakerProfileInput } from '@/lib/api/podcasts'
import { QUERY_KEYS } from '@/lib/api/query-client'
import { useToast } from '@/lib/hooks/use-toast'
import { useTranslation } from '@/lib/hooks/use-translation'
import { getApiErrorMessage } from '@/lib/utils/error-handler'

import {
  ACTIVE_EPISODE_STATUSES,
  EpisodeProfile,
  EpisodeStatusGroups,
  PodcastEpisode,
  PodcastGenerationRequest,
  groupEpisodesByStatus,
  speakerUsageMap,
} from '@/lib/types/podcasts'

// Only the server's detail bypasses translation; a network or timeout error
// yields '' so the localized fallback is shown instead of axios's message.
const serverDetail = (error: unknown): string => {
  const detail = (error as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
  return typeof detail === 'string' ? detail : ''
}

const EPISODES_POLL_MS = 15_000

export function useLanguages() {
  return useQuery({
    queryKey: QUERY_KEYS.languages,
    queryFn: podcastsApi.listLanguages,
    staleTime: Infinity,
  })
}

interface EpisodeStatusCounts {
  total: number
  running: number
  completed: number
  failed: number
  pending: number
}

function hasActiveEpisodes(episodes: PodcastEpisode[]) {
  return episodes.some((episode) => {
    const status = episode.job_status ?? 'unknown'
    return ACTIVE_EPISODE_STATUSES.includes(status)
  })
}

// Generate and Retry return once the job is queued, but the worker creates the
// episode only when it runs the job. Until these jobs finish, the list keeps
// polling even though it has no active episode to show.
const unfinishedJobs = new Set<string>()

async function fetchEpisodes() {
  // Check the jobs before reading the list: once a job has finished, the list
  // read after it is final. A failed check keeps the job for the next poll.
  const finishedJobs: string[] = []
  await Promise.all(
    [...unfinishedJobs].map(async (jobId) => {
      const status = await podcastsApi.getJobStatus(jobId).catch(() => 'new')
      if (status !== 'new' && status !== 'running') {
        finishedJobs.push(jobId)
      }
    })
  )
  const episodes = await podcastsApi.listEpisodes()
  // Only now: if the list cannot be read, the next poll has to try again.
  finishedJobs.forEach((jobId) => unfinishedJobs.delete(jobId))
  return episodes
}

export function usePodcastEpisodes(options?: { autoRefresh?: boolean }) {
  const { autoRefresh = true } = options ?? {}

  const query = useQuery({
    queryKey: QUERY_KEYS.podcastEpisodes,
    queryFn: fetchEpisodes,
    refetchInterval: (current) => {
      if (!autoRefresh) {
        return false
      }

      if (unfinishedJobs.size > 0) {
        return EPISODES_POLL_MS
      }

      const data = current.state.data as PodcastEpisode[] | undefined
      if (!data || data.length === 0) {
        return false
      }

      return hasActiveEpisodes(data) ? EPISODES_POLL_MS : false
    },
  })

  const episodes = useMemo(() => query.data ?? [], [query.data])

  const statusGroups = useMemo<EpisodeStatusGroups>(
    () => groupEpisodesByStatus(episodes),
    [episodes]
  )

  const statusCounts = useMemo<EpisodeStatusCounts>(
    () => ({
      total: episodes.length,
      running: statusGroups.running.length,
      completed: statusGroups.completed.length,
      failed: statusGroups.failed.length,
      pending: statusGroups.pending.length,
    }),
    [episodes.length, statusGroups]
  )

  const active = useMemo(() => hasActiveEpisodes(episodes), [episodes])

  return {
    ...query,
    episodes,
    statusGroups,
    statusCounts,
    hasActiveEpisodes: active,
  }
}

export function useRetryPodcastEpisode() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (episodeId: string) => podcastsApi.retryEpisode(episodeId),
    onSuccess: async (response) => {
      unfinishedJobs.add(response.job_id)
      await queryClient.refetchQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.retryStarted'),
        description: t('podcasts.retryStartedDesc'),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToRetry'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useDeletePodcastEpisode() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (episodeId: string) => podcastsApi.deleteEpisode(episodeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.episodeDeleted'),
        description: t('podcasts.episodeDeletedDesc'),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToDeleteEpisode'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useEpisodeProfiles() {
  const query = useQuery({
    queryKey: QUERY_KEYS.episodeProfiles,
    queryFn: podcastsApi.listEpisodeProfiles,
  })

  return {
    ...query,
    episodeProfiles: query.data ?? [],
  }
}

export function useCreateEpisodeProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (payload: EpisodeProfileInput) =>
      podcastsApi.createEpisodeProfile(payload),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.profileCreated'),
        description: t('podcasts.profileCreatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToCreateProfile'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useUpdateEpisodeProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: ({
      profileId,
      payload,
    }: {
      profileId: string
      payload: EpisodeProfileInput
    }) => podcastsApi.updateEpisodeProfile(profileId, payload),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.profileUpdated'),
        description: t('podcasts.profileUpdatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToUpdateProfile'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useDeleteEpisodeProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: ({ profileId }: { profileId: string; name: string }) =>
      podcastsApi.deleteEpisodeProfile(profileId),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.profileDeleted'),
        description: t('podcasts.profileDeletedDesc', { name: variables.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToDeleteProfile'),
        description: getApiErrorMessage(serverDetail(error), t, 'podcasts.failedToDeleteProfileDesc'),
        variant: 'destructive',
      })
    },
  })
}

export function useDuplicateEpisodeProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (profileId: string) =>
      podcastsApi.duplicateEpisodeProfile(profileId),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.profileDuplicated'),
        description: t('podcasts.profileDuplicatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToDuplicateProfile'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useSpeakerProfiles(episodeProfiles?: EpisodeProfile[]) {
  const query = useQuery({
    queryKey: QUERY_KEYS.speakerProfiles,
    queryFn: podcastsApi.listSpeakerProfiles,
  })

  const speakerProfiles = useMemo(() => query.data ?? [], [query.data])

  const usage = useMemo(
    () => speakerUsageMap(speakerProfiles, episodeProfiles),
    [speakerProfiles, episodeProfiles]
  )

  return {
    ...query,
    speakerProfiles,
    usage,
  }
}

export function useCreateSpeakerProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (payload: SpeakerProfileInput) =>
      podcastsApi.createSpeakerProfile(payload),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.speakerProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.speakerCreated'),
        description: t('podcasts.speakerCreatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToCreateSpeaker'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useUpdateSpeakerProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: ({
      profileId,
      payload,
    }: {
      profileId: string
      payload: SpeakerProfileInput
    }) => podcastsApi.updateSpeakerProfile(profileId, payload),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.speakerProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.speakerUpdated'),
        description: t('podcasts.speakerUpdatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToUpdateSpeaker'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useDeleteSpeakerProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: ({ profileId }: { profileId: string; name: string }) =>
      podcastsApi.deleteSpeakerProfile(profileId),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.speakerProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.episodeProfiles })
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.speakerDeleted'),
        description: t('podcasts.speakerDeletedDesc', { name: variables.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToDeleteSpeaker'),
        description: getApiErrorMessage(serverDetail(error), t, 'podcasts.failedToDeleteSpeakerDesc'),
        variant: 'destructive',
      })
    },
  })
}

export function useDuplicateSpeakerProfile() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (profileId: string) =>
      podcastsApi.duplicateSpeakerProfile(profileId),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.speakerProfiles })
      toast({
        title: t('podcasts.speakerDuplicated'),
        description: t('podcasts.speakerDuplicatedDesc', { name: data.name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToDuplicateSpeaker'),
        description: getApiErrorMessage(serverDetail(error), t, 'common.error'),
        variant: 'destructive',
      })
    },
  })
}

export function useGeneratePodcast() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { t } = useTranslation()

  return useMutation({
    mutationFn: (payload: PodcastGenerationRequest) =>
      podcastsApi.generatePodcast(payload),
    onSuccess: async (response) => {
      unfinishedJobs.add(response.job_id)
      await queryClient.refetchQueries({ queryKey: QUERY_KEYS.podcastEpisodes })
      toast({
        title: t('podcasts.generationStarted'),
        description: t('podcasts.generationStartedDesc', { name: response.episode_name }),
      })
    },
    onError: (error: unknown) => {
      toast({
        title: t('podcasts.failedToStartGeneration'),
        description: getApiErrorMessage(serverDetail(error), t, 'podcasts.tryAgainMoment'),
        variant: 'destructive',
      })
    },
  })
}
