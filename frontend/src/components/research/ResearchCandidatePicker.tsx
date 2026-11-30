'use client'

import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ScrollArea } from '@/components/ui/scroll-area'
import { LoaderIcon } from 'lucide-react'
import { useTranslation } from '@/lib/hooks/use-translation'
import type { ResearchCandidate } from '@/lib/types/api'

interface ResearchCandidatePickerProps {
  candidates: ResearchCandidate[]
  selectedIds: string[]
  onToggle: (candidateId: string) => void
  onToggleMany: (candidateIds: string[]) => void
  onImport: (payload: { candidate_ids: string[]; embed: boolean }) => void
  isImporting?: boolean
}

/**
 * Multi-select list of search candidates. Candidates without extractable text
 * (fetch_status failed/empty) and already-imported URLs are shown with a badge
 * and cannot be selected, since importing them is refused by the import job.
 */
export function ResearchCandidatePicker({
  candidates,
  selectedIds,
  onToggle,
  onToggleMany,
  onImport,
  isImporting = false,
}: ResearchCandidatePickerProps) {
  const { t } = useTranslation()
  const [embed, setEmbed] = useState(true)

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])

  const importable = useMemo(
    () =>
      candidates.filter(
        (candidate) => candidate.fetch_status === 'ok' && !candidate.already_imported
      ),
    [candidates]
  )
  const importableIds = useMemo(() => importable.map((candidate) => candidate.id), [importable])
  const selectedImportableIds = useMemo(
    () => importableIds.filter((id) => selectedSet.has(id)),
    [importableIds, selectedSet]
  )

  const allSelected = importableIds.length > 0 && selectedImportableIds.length === importableIds.length
  const someSelected = selectedImportableIds.length > 0 && !allSelected

  const handleImport = () => {
    if (selectedImportableIds.length === 0 || isImporting) return
    onImport({ candidate_ids: selectedImportableIds, embed })
  }

  const handleEmbedChange = (checked: boolean | 'indeterminate') => {
    setEmbed(checked === true)
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">
          {t('research.resultsCount', { count: candidates.length })}
        </span>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox
            checked={allSelected ? true : someSelected ? 'indeterminate' : false}
            disabled={importableIds.length === 0}
            onCheckedChange={() => onToggleMany(importableIds)}
            aria-label={t('research.selectAll')}
          />
          {t('research.selectAll')}
        </label>
      </div>

      <ScrollArea className="h-[280px] pr-2">
        <ul className="flex flex-col gap-2" aria-label={t('research.resultsCount', { count: candidates.length })}>
          {candidates.map((candidate) => {
            const isImportable = candidate.fetch_status === 'ok' && !candidate.already_imported
            const isSelected = selectedSet.has(candidate.id)
            return (
              <li
                key={candidate.id}
                className="flex items-start gap-3 rounded-md border p-3"
              >
                <Checkbox
                  checked={isSelected}
                  disabled={!isImportable}
                  onCheckedChange={() => onToggle(candidate.id)}
                  aria-label={candidate.title ?? candidate.url}
                  title={isImportable ? undefined : t('research.notImportable')}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={candidate.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="truncate text-sm font-medium hover:underline"
                      title={candidate.url}
                    >
                      {candidate.title ?? candidate.domain}
                    </a>
                    <span className="text-xs text-muted-foreground">{candidate.domain}</span>
                    {candidate.already_imported && (
                      <Badge variant="secondary">{t('research.duplicate')}</Badge>
                    )}
                    {candidate.fetch_status === 'failed' && (
                      <Badge variant="destructive">{t('research.failed')}</Badge>
                    )}
                    {candidate.fetch_status === 'empty' && (
                      <Badge variant="outline">{t('research.empty')}</Badge>
                    )}
                  </div>
                  {candidate.excerpt && (
                    <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">
                      {candidate.excerpt}
                    </p>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      </ScrollArea>

      <div className="flex items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          <Checkbox
            checked={embed}
            onCheckedChange={handleEmbedChange}
            aria-label={t('research.embedLabel')}
          />
          {t('research.embedLabel')}
        </label>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground" aria-live="polite">
            {t('research.selectedCount', { count: selectedImportableIds.length })}
          </span>
          <Button onClick={handleImport} disabled={selectedImportableIds.length === 0 || isImporting}>
            {isImporting ? <LoaderIcon className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
            {isImporting ? t('research.importing') : t('research.importSelected')}
          </Button>
        </div>
      </div>
    </div>
  )
}
