import { ReactNode } from 'react'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AxiosError, type AxiosResponse } from 'axios'
import { toast } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import apiClient from '@/lib/api/client'
import type { EpisodeProfileInput, SpeakerProfileInput } from '@/lib/api/podcasts'
import i18n from '@/lib/i18n'
import {
  useCreateEpisodeProfile,
  useCreateSpeakerProfile,
  useDeleteEpisodeProfile,
  useDeletePodcastEpisode,
  useDeleteSpeakerProfile,
  useDuplicateEpisodeProfile,
  useDuplicateSpeakerProfile,
  useGeneratePodcast,
  useRetryPodcastEpisode,
  useUpdateEpisodeProfile,
  useUpdateSpeakerProfile,
} from './use-podcasts'

vi.unmock('@/lib/hooks/use-translation')
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

const speaker: SpeakerProfileInput = {
  name: 'solo_expert', description: 'Main host',
  speakers: [{ name: 'Ava', voice_id: 'en-US-AvaNeural', backstory: 'Host', personality: 'Brisk' }],
}
const episode: EpisodeProfileInput = {
  name: 'tech_discussion', description: 'Tech news', speaker_config: 'speaker_profile:1',
  default_briefing: 'Summarise the day.', num_segments: 5,
}
const generation = { episode_profile: 'tech_discussion', speaker_profile: 'solo_expert', episode_name: 'Today' }
const conflict = "Speaker profile 'solo_expert' already exists"

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

function apiError(status: number, detail: unknown) {
  const message = `Request failed with status code ${status}`
  const response = { status, data: { detail } } as AxiosResponse
  return new AxiosError(message, 'ERR_BAD_REQUEST', undefined, undefined, response)
}

async function expectErrorToast(title: string, description: string) {
  await waitFor(() => {
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(title, { description })
  })
}

describe('podcast error toasts (#1451)', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    await i18n.changeLanguage('en-US')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([
    ['delete an episode', useDeletePodcastEpisode, 'episode:1', 'Failed to delete episode'],
    ['create an episode profile', useCreateEpisodeProfile, episode, 'Failed to create profile'],
    ['update an episode profile', useUpdateEpisodeProfile, { profileId: 'p:1', payload: episode }, 'Failed to update profile'],
    ['delete an episode profile', useDeleteEpisodeProfile, { profileId: 'p:1', name: 'p' }, 'Failed to delete profile'],
    ['duplicate an episode profile', useDuplicateEpisodeProfile, 'p:1', 'Failed to duplicate profile'],
    ['create a speaker profile', useCreateSpeakerProfile, speaker, 'Failed to create speaker profile'],
    ['update a speaker profile', useUpdateSpeakerProfile, { profileId: 'p:1', payload: speaker }, 'Failed to update speaker profile'],
    ['delete a speaker profile', useDeleteSpeakerProfile, { profileId: 'p:1', name: 'p' }, 'Failed to delete speaker profile'],
    ['duplicate a speaker profile', useDuplicateSpeakerProfile, 'p:1', 'Failed to duplicate speaker profile'],
  ])('shows why the server refused to %s', async (_action, useAction, variables, title) => {
    for (const method of ['post', 'put', 'delete'] as const) {
      vi.spyOn(apiClient, method).mockRejectedValue(apiError(409, conflict))
    }
    const { result } = renderHook(() => (useAction as () => { mutate: (variables: unknown) => void })(), { wrapper })
    act(() => result.current.mutate(variables))
    await expectErrorToast(title, conflict)
  })

  it.each([
    { reason: 'there is no response', error: new AxiosError('Network Error', 'ERR_NETWORK') },
    {
      reason: 'the server returns a list of validation errors',
      error: apiError(422, [{ type: 'missing', loc: ['body', 'speakers'], msg: 'Field required' }]),
    },
  ])('keeps the translated fallback when $reason', async ({ error }) => {
    await i18n.changeLanguage('fr-FR')
    vi.spyOn(apiClient, 'post').mockRejectedValueOnce(error)
    const { result } = renderHook(useCreateSpeakerProfile, { wrapper })
    act(() => result.current.mutate(speaker))
    await expectErrorToast("Échec de la création du profil d'intervenant", 'Erreur')
  })

  it.each([
    ['Retry', useRetryPodcastEpisode, 'episode:1', 'Failed to retry episode', 'Error'],
    ['Generate', useGeneratePodcast, generation, 'Failed to start generation', 'Please try again in a moment.'],
  ])('%s keeps its fallback on a list of validation errors', async (_name, useAction, variables, title, fallback) => {
    vi.spyOn(apiClient, 'post').mockRejectedValueOnce(apiError(422, [{ type: 'missing', loc: ['body'], msg: 'Field required' }]))
    const { result } = renderHook(() => (useAction as () => { mutate: (variables: unknown) => void })(), { wrapper })
    act(() => result.current.mutate(variables))
    await expectErrorToast(title, fallback)
  })
})
