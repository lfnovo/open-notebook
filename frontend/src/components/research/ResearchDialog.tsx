'use client'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { LoaderIcon, Globe } from 'lucide-react'
import { ResearchSearchBox } from './ResearchSearchBox'
import { ResearchCandidatePicker } from './ResearchCandidatePicker'
import { useResearch } from '@/lib/hooks/use-research'
import { useTranslation } from '@/lib/hooks/use-translation'

interface ResearchDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  notebookId: string
}

/**
 * Deep-research entry point: search the web from inside a notebook, review
 * the candidates (duplicate/failed badges, multi-select) and turn the chosen
 * ones into notebook sources.
 */
export function ResearchDialog({ open, onOpenChange, notebookId }: ResearchDialogProps) {
  const { t } = useTranslation()
  const research = useResearch(notebookId)

  const handleOpenChange = (nextOpen: boolean) => {
    onOpenChange(nextOpen)
    // Reset the flow when the dialog closes so reopening starts clean. Radix
    // reports every close path (button, Escape, outside click) here, which
    // makes a dedicated close-effect unnecessary.
    if (!nextOpen) {
      research.reset()
    }
  }

  const { candidates, jobStatus } = research
  const hasResults = !research.isPolling && jobStatus === 'completed' && candidates.length > 0
  const hasNoResults = !research.isPolling && jobStatus === 'completed' && candidates.length === 0

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Globe className="h-5 w-5" aria-hidden />
            {t('research.title')}
          </DialogTitle>
          <DialogDescription>{t('research.description')}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <ResearchSearchBox
            onSubmit={(query) => research.startSearch({ query })}
            isSubmitting={research.isSubmittingSearch}
            disabled={research.isPolling}
          />

          {research.isPolling && (
            <div className="flex items-center justify-center gap-3 rounded-md border p-6 text-sm text-muted-foreground">
              <LoaderIcon className="h-4 w-4 animate-spin" aria-hidden />
              {t('research.searching')}
            </div>
          )}

          {!research.isPolling && jobStatus === 'failed' && (
            <p role="alert" className="text-sm text-destructive">
              {t('research.searchFailed')}
            </p>
          )}

          {hasNoResults && (
            <div className="rounded-md border p-6 text-center">
              <p className="text-sm font-medium">{t('research.noResults')}</p>
              <p className="mt-1 text-xs text-muted-foreground">{t('research.noResultsDesc')}</p>
            </div>
          )}

          {hasResults && (
            <ResearchCandidatePicker
              candidates={candidates}
              selectedIds={research.selectedIds}
              onToggle={research.toggleCandidate}
              onToggleMany={research.toggleMany}
              onImport={(payload) => research.importCandidates(payload)}
              isImporting={research.isImporting}
            />
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {t('common.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
