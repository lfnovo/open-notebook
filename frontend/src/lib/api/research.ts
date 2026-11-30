import apiClient from './client'
import {
  ResearchCandidatesResponse,
  ResearchImportRequest,
  ResearchJobResponse,
  ResearchSearchRequest,
} from '@/lib/types/api'

/**
 * Deep research flow (search web → candidates → import), mirroring
 * api/routers/research.py. Both POST endpoints queue a worker command and
 * answer immediately with the job id; the search candidates are read by
 * polling GET /research/candidates/{job_id}.
 */
export const researchApi = {
  /** Queue a web search for a notebook. */
  search: async (data: ResearchSearchRequest) => {
    const response = await apiClient.post<ResearchJobResponse>('/research/search', data)
    return response.data
  },

  /** Poll a search job: command status plus the candidate list when finished. */
  candidates: async (jobId: string) => {
    const response = await apiClient.get<ResearchCandidatesResponse>(
      `/research/candidates/${jobId}`
    )
    return response.data
  },

  /** Queue the import of selected candidates as notebook sources. */
  import: async (data: ResearchImportRequest) => {
    const response = await apiClient.post<ResearchJobResponse>('/research/import', data)
    return response.data
  },
}
