'use client'

import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LoaderIcon } from 'lucide-react'
import { useTranslation } from '@/lib/hooks/use-translation'

interface ResearchSearchBoxProps {
  /** Called with the trimmed query when the form is valid. */
  onSubmit: (query: string) => void
  /** True while a search submit is in flight (button label + spinner). */
  isSubmitting?: boolean
  /** Disables the whole box (e.g. while polling a previous job). */
  disabled?: boolean
}

/** Query input plus submit button for the deep-research web search. */
export function ResearchSearchBox({
  onSubmit,
  isSubmitting = false,
  disabled = false,
}: ResearchSearchBoxProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    const trimmed = query.trim()
    if (!trimmed || disabled || isSubmitting) return
    onSubmit(trimmed)
  }

  return (
    <form onSubmit={handleSubmit} className="flex gap-2" role="search">
      {/* The placeholder is not a substitute for a real accessible name. */}
      <label htmlFor="research-query" className="sr-only">
        {t('research.queryLabel')}
      </label>
      <Input
        id="research-query"
        type="text"
        autoComplete="off"
        placeholder={t('research.queryPlaceholder')}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        disabled={disabled || isSubmitting}
        className="flex-1"
      />
      <Button
        type="submit"
        disabled={disabled || isSubmitting || !query.trim()}
        aria-label={t('research.search')}
      >
        {isSubmitting ? <LoaderIcon className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : null}
        {isSubmitting ? t('research.searching') : t('research.search')}
      </Button>
    </form>
  )
}
