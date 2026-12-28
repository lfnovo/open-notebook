'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { MarkdownRenderer } from '@/components/ui/markdown-renderer'
import { sourcesApi } from '@/lib/api/sources'
import { QUERY_KEYS } from '@/lib/api/query-client'
import { useSource, useUpdateSource, useDeleteSource } from '@/lib/hooks/use-sources'
import { insightsApi, SourceInsightResponse } from '@/lib/api/insights'
import { transformationsApi } from '@/lib/api/transformations'
import { embeddingApi } from '@/lib/api/embedding'
import { SourceDetailResponse } from '@/lib/types/api'
import { Transformation } from '@/lib/types/transformations'
import { LoadingSpinner } from '@/components/common/LoadingSpinner'
import { ContentUnavailable } from '@/components/common/ContentUnavailable'
import { getApiErrorMessage, isNotFoundError } from '@/lib/utils/error-handler'
import { InlineEdit } from '@/components/common/InlineEdit'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { AlignStart } from '@/components/ui/directional-icons'
import {
  Link as LinkIcon,
  Upload,
  ExternalLink,
  Download,
  Copy,
  CheckCircle,
  MoreVertical,
  Trash2,
  Sparkles,
  Plus,
  Lightbulb,
  Database,
  AlertCircle,
  MessageSquare,
} from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { formatDateTime, getDateLocale } from '@/lib/utils/date-locale'
import { markdownPreview } from '@/lib/utils/markdown-preview'
import { toast } from 'sonner'
import { useTranslation } from '@/lib/hooks/use-translation'
import { SourceInsightDialog } from '@/components/sources/SourceInsightDialog'
import { NotebookAssociations } from '@/components/sources/NotebookAssociations'

interface SourceDetailContentProps {
  sourceId: string
  showChatButton?: boolean
  onChatClick?: () => void
  onClose?: () => void
}

const safeExternalHref = (url: string | null | undefined): string | null => {
  if (!url) return null

  try {
    const parsedUrl = new URL(url)
    return ['http:', 'https:'].includes(parsedUrl.protocol) ? parsedUrl.href : null
  } catch {
    return null
  }
}

export function SourceDetailContent(props: SourceDetailContentProps) {
  // Remount per source so all per-source UI state (active tab, transient
  // flags, insight selection…) resets on navigation, without parents needing
  // to key the component. The source data itself is cached by React Query, so
  // remounting is cheap: a cached source renders immediately.
  return <SourceDetailContentInner key={props.sourceId} {...props} />
}

function SourceDetailContentInner({
  sourceId,
  showChatButton = false,
  onChatClick,
  onClose
}: SourceDetailContentProps) {
  const { t, language } = useTranslation()
  const queryClient = useQueryClient()
  const [insights, setInsights] = useState<SourceInsightResponse[]>([])
  const [transformations, setTransformations] = useState<Transformation[]>([])
  const [selectedTransformation, setSelectedTransformation] = useState<string>('')
  const [loadingInsights, setLoadingInsights] = useState(false)
  const [creatingInsight, setCreatingInsight] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isEmbedding, setIsEmbedding] = useState(false)
  const [isDownloadingFile, setIsDownloadingFile] = useState(false)
  const [fileAvailable, setFileAvailable] = useState<boolean | null>(null)
  const [selectedInsight, setSelectedInsight] = useState<SourceInsightResponse | null>(null)
  const [insightToDelete, setInsightToDelete] = useState<string | null>(null)
  const [deletingInsight, setDeletingInsight] = useState(false)
  const insightPollingRef = useRef<AbortController | null>(null)

  // A 404 means the source was deleted (e.g. a dangling chat/ask reference) —
  // handled by the shared "content no longer exists" state. The global query
  // client never retries 404s, so the not-found state shows immediately.
  const { data: source, isPending, error: loadQueryError, refetch: refetchSource } = useSource(sourceId)
  const loadError = loadQueryError ? (isNotFoundError(loadQueryError) ? 'not-found' : 'error') : null
  const updateSource = useUpdateSource()
  const deleteSource = useDeleteSource()

  // file_available comes from the source payload; downloads may flip it later,
  // so keep it as local state synced from the query data.
  useEffect(() => {
    setFileAvailable(typeof source?.file_available === 'boolean' ? source.file_available : null)
  }, [source?.file_available])

  const fetchInsights = useCallback(async () => {
    try {
      setLoadingInsights(true)
      const data = await insightsApi.listForSource(sourceId)
      setInsights(data)
    } catch (err) {
      console.error('Failed to fetch insights:', err)
    } finally {
      setLoadingInsights(false)
    }
  }, [sourceId])

  const fetchTransformations = useCallback(async () => {
    try {
      const data = await transformationsApi.list()
      setTransformations(data)
    } catch (err) {
      console.error('Failed to fetch transformations:', err)
    }
  }, [])

  useEffect(() => {
    if (sourceId) {
      void fetchInsights()
      void fetchTransformations()
    }
  }, [fetchInsights, fetchTransformations, sourceId])

  useEffect(() => () => insightPollingRef.current?.abort(), [])

  const createInsight = async () => {
    if (!selectedTransformation) {
      toast.error(t('sources.selectTransformation'))
      return
    }

    insightPollingRef.current?.abort()
    const controller = new AbortController()
    insightPollingRef.current = controller

    try {
      setCreatingInsight(true)
      const response = await insightsApi.create(sourceId, {
        transformation_id: selectedTransformation
      })
      if (controller.signal.aborted) return

      // Show toast for async operation
      toast.success(t('sources.insightGenerationStarted'))
      setSelectedTransformation('')

      // Poll for command completion if we have a command_id
      if (response.command_id) {
        // Poll in background (don't block UI)
        insightsApi.waitForCommand(response.command_id, {
          intervalMs: 2000,
          signal: controller.signal,
        }).then(async status => {
          if (controller.signal.aborted) return

          await fetchInsights()
          if (controller.signal.aborted) return
          // Invalidate sources queries so notebook page refreshes with updated insights_count
          queryClient.invalidateQueries({ queryKey: ['sources'] })
          if (status?.status !== 'completed') {
            toast.error(getApiErrorMessage(status?.error_message ?? '', (key) => t(key), 'common.error'))
          }
        }).catch(err => {
          if (controller.signal.aborted) return
          console.error('Error waiting for insight command:', err)
          toast.error(t('common.error'))
        }).finally(() => {
          if (insightPollingRef.current === controller) {
            insightPollingRef.current = null
          }
        })
      } else {
        // Fallback: refresh after delay if no command_id
        setTimeout(() => {
          if (controller.signal.aborted) return
          void fetchInsights()
          // Also invalidate sources queries
          queryClient.invalidateQueries({ queryKey: ['sources'] })
          if (insightPollingRef.current === controller) {
            insightPollingRef.current = null
          }
        }, 5000)
      }
    } catch (err) {
      if (controller.signal.aborted) return
      console.error('Failed to create insight:', err)
      // Show the server's reason when there is one; a network error has no
      // detail and keeps the localized generic message.
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      toast.error(getApiErrorMessage(detail ?? '', (key) => t(key), 'common.error'))
      if (insightPollingRef.current === controller) {
        insightPollingRef.current = null
      }
    } finally {
      if (!controller.signal.aborted) {
        setCreatingInsight(false)
      }
    }
  }

  const handleDeleteInsight = async (e?: React.MouseEvent) => {
    e?.preventDefault()
    if (!insightToDelete) return

    try {
      setDeletingInsight(true)
      await insightsApi.delete(insightToDelete)
      toast.success(t('common.success'))
      setInsightToDelete(null)
      await fetchInsights()
    } catch (err) {
      console.error('Failed to delete insight:', err)
      toast.error(t('common.error'))
    } finally {
      setDeletingInsight(false)
    }
  }

  const handleUpdateTitle = async (title: string) => {
    if (!source || title === source.title) return

    try {
      await updateSource.mutateAsync({ id: sourceId, data: { title } })
      // The mutation invalidates the source queries (list + detail); patch the
      // detail cache immediately so the title doesn't flash back while the
      // refetch is in flight.
      queryClient.setQueryData<SourceDetailResponse>(
        QUERY_KEYS.source(sourceId),
        (previous) => (previous ? { ...previous, title } : previous)
      )
    } catch (err) {
      // The mutation hook already shows an error toast.
      console.error('Failed to update source title:', err)
      await refetchSource()
    }
  }

  const handleEmbedContent = async () => {
    if (!source) return

    try {
      setIsEmbedding(true)
      const response = await embeddingApi.embedContent(sourceId, 'source')
      toast.success(response.message || t('common.success'))
      await refetchSource()
    } catch (err) {
      console.error('Failed to embed content:', err)
      toast.error(t('common.error'))
    } finally {
      setIsEmbedding(false)
    }
  }

  const extractFilename = (pathOrUrl: string | undefined, fallback: string) => {
    if (!pathOrUrl) {
      return fallback
    }
    const segments = pathOrUrl.split(/[/\\]/)
    return segments.pop() || fallback
  }

  const parseContentDisposition = (header?: string | null) => {
    if (!header) {
      return null
    }
    const match = header.match(/filename\*?=([^;]+)/i)
    if (!match) {
      return null
    }
    const value = match[1].trim()
    if (value.toLowerCase().startsWith("utf-8''")) {
      return decodeURIComponent(value.slice(7))
    }
    return value.replace(/^["']|["']$/g, '')
  }

  const handleDownloadFile = async () => {
    if (!source?.asset?.file_path || isDownloadingFile || fileAvailable === false) {
      return
    }

    try {
      setIsDownloadingFile(true)
      const response = await sourcesApi.downloadFile(source.id)
      const filenameFromHeader = parseContentDisposition(
        response.headers?.['content-disposition'] as string | undefined
      )
      const fallbackName = extractFilename(source.asset.file_path, `source-${source.id}`)
      const filename = filenameFromHeader || fallbackName

      const blobUrl = window.URL.createObjectURL(response.data)
      const link = document.createElement('a')
      link.href = blobUrl
      link.download = filename
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(blobUrl)
      setFileAvailable(true)
      toast.success(t('common.success'))
    } catch (err) {
      console.error('Failed to download file:', err)
      if (isNotFoundError(err)) {
        setFileAvailable(false)
        toast.error(t('sources.fileUnavailable'))
      } else {
        toast.error(t('common.error'))
      }
    } finally {
      setIsDownloadingFile(false)
    }
  }

  const getSourceIcon = () => {
    if (!source) return null
    if (source.asset?.url) return <LinkIcon className="h-5 w-5" />
    if (source.asset?.file_path) return <Upload className="h-5 w-5" />
    return <AlignStart className="h-5 w-5" />
  }

  const getSourceType = () => {
    if (!source) return 'unknown'
    if (source.asset?.url) return 'link'
    if (source.asset?.file_path) return 'file'
    return 'text'
  }

  const externalHref = useMemo(() => safeExternalHref(source?.asset?.url), [source?.asset?.url])

  const handleCopyUrl = useCallback(() => {
    if (source?.asset?.url) {
      navigator.clipboard.writeText(source.asset.url)
      setCopied(true)
      toast.success(t('sources.urlCopied'))
      setTimeout(() => setCopied(false), 2000)
    }
  }, [source, t])

  const handleOpenExternal = useCallback(() => {
    if (externalHref) {
      window.open(externalHref, '_blank', 'noopener,noreferrer')
    }
  }, [externalHref])

  const getYouTubeVideoId = (url: string): string | null => {
    const patterns = [
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([^&\n?#]+)/,
      /youtube\.com\/watch\?.*v=([^&\n?#]+)/
    ]

    for (const pattern of patterns) {
      const match = url.match(pattern)
      if (match) return match[1]
    }
    return null
  }

  const isYouTubeUrl = useMemo(() => {
    if (!externalHref) return false
    return !!(getYouTubeVideoId(externalHref))
  }, [externalHref])

  const youTubeVideoId = useMemo(() => {
    if (!externalHref) return null
    return getYouTubeVideoId(externalHref)
  }, [externalHref])

  const handleDelete = async () => {
    if (!source) return

    if (confirm(t('sources.deleteSourceConfirm') || t('common.confirm'))) {
      try {
        // The mutation hook shows the toasts and invalidates the source
        // queries, so a reopened dialog can't serve the deleted source from
        // the cache.
        await deleteSource.mutateAsync(source.id)
        onClose?.()
      } catch (error) {
        console.error('Failed to delete source:', error)
      }
    }
  }

  if (isPending) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <LoadingSpinner />
      </div>
    )
  }

  // A definitive 404 always wins, even when React Query still holds stale
  // data from before the source was deleted (retained data on a failed
  // refetch). A transient refetch error over good cached data does not
  // replace the rendered source.
  if (loadError === 'not-found' || !source) {
    return (
      <ContentUnavailable
        variant={loadError ?? 'error'}
        onClose={onClose}
      />
    )
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="pb-5 pe-10">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <InlineEdit
              value={source.title || ''}
              onSave={handleUpdateTitle}
              className="text-2xl font-bold"
              inputClassName="text-2xl font-bold"
              placeholder={t('sources.titlePlaceholder')}
              emptyText={t('sources.untitledSource')}
            />
            <p className="mt-1 font-mono text-xs text-muted-foreground">
              {t('sources.id')}: {source.id}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {getSourceIcon()}
            <Badge variant="secondary" className="text-sm">
              {getSourceType()}
            </Badge>

            {/* Chat with source button - only in modal */}
            {showChatButton && onChatClick && (
              <Button variant="outline" size="sm" onClick={onChatClick}>
                <MessageSquare className="h-4 w-4 me-2" />
                {t('chat.chatWith', { name: t('navigation.sources') })}
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" aria-label={t('common.actions')}>
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {source.asset?.file_path && (
                  <>
                    <DropdownMenuItem
                      onClick={handleDownloadFile}
                      disabled={isDownloadingFile || fileAvailable === false}
                    >
                      <Download className="me-2 h-4 w-4" />
                      {fileAvailable === false
                        ? t('sources.fileUnavailable')
                        : isDownloadingFile
                          ? t('sources.preparing')
                          : t('sources.downloadFile')}
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                  </>
                )}
                <DropdownMenuItem
                  onClick={handleEmbedContent}
                  disabled={isEmbedding || source.embedded}
                >
                  <Database className="me-2 h-4 w-4" />
                  {isEmbedding ? t('sources.embedding') : source.embedded ? t('sources.alreadyEmbedded') : t('sources.embedContent')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive"
                  onClick={handleDelete}
                >
                  <Trash2 className="me-2 h-4 w-4" />
                  {t('sources.deleteSource')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      {/* Why processing failed, when the source carries a reason */}
      {source.status === 'failed' && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>{t('sources.statusFailedDesc')}</AlertTitle>
          {typeof source.processing_info?.error === 'string' && source.processing_info.error && (
            <AlertDescription className="break-words">
              {source.processing_info.error}
            </AlertDescription>
          )}
        </Alert>
      )}

      {/* Tabs Content */}
      <div className="flex-1 overflow-y-auto">
        <Tabs defaultValue="content" className="w-full">
          <TabsList className="w-full sticky top-0 z-10 bg-card">
            <TabsTrigger value="content">{t('sources.content')}</TabsTrigger>
            <TabsTrigger value="insights">
              {t('common.insights')} {insights.length > 0 && `(${insights.length})`}
            </TabsTrigger>
            <TabsTrigger value="details">{t('sources.details')}</TabsTrigger>
          </TabsList>

          <TabsContent value="content" className="mt-5">
            <section>
              {externalHref && !isYouTubeUrl && (
                <p className="mb-4 flex items-center gap-2 text-xs text-muted-foreground">
                  <LinkIcon className="h-3.5 w-3.5 shrink-0" />
                  <a
                    href={externalHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate font-mono hover:underline"
                  >
                    {source.asset?.url}
                  </a>
                </p>
              )}
              {isYouTubeUrl && youTubeVideoId && (
                <div className="mb-6">
                  <div className="aspect-video rounded-md overflow-hidden bg-black">
                    <iframe
                      src={`https://www.youtube.com/embed/${youTubeVideoId}`}
                      title={t('common.accessibility.ytVideo')}
                      className="w-full h-full"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                      allowFullScreen
                    />
                  </div>
                  {externalHref && (
                    <div className="mt-2">
                      <a
                        href={externalHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-sm text-muted-foreground hover:underline inline-flex items-center gap-1"
                      >
                        <ExternalLink className="h-3 w-3" />
                        {t('sources.openOnYoutube')}
                      </a>
                    </div>
                  )}
                </div>
              )}
              <MarkdownRenderer>
                {source.full_text || t('sources.noContent')}
              </MarkdownRenderer>
            </section>
          </TabsContent>

          <TabsContent value="insights" className="mt-5">
            <section>
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-2 text-[15.5px] font-medium">
                  <Lightbulb className="h-4 w-4 text-teal" />
                  {t('common.insights')}
                  <span className="font-mono text-xs text-muted-foreground">{insights.length}</span>
                </h3>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {t('sources.insightsDesc')}
              </p>

              {/* Create New Insight */}
              <div className="mt-5 border-b border-border pb-5">
                <Label
                  htmlFor="transformation-select"
                  className="mb-3 text-sm font-medium flex items-center gap-2"
                >
                  <Sparkles className="h-4 w-4 text-teal" />
                  {t('sources.generateNewInsight')}
                </Label>
                <div className="flex gap-2">
                  <Select
                    name="transformation"
                    value={selectedTransformation}
                    onValueChange={setSelectedTransformation}
                    disabled={creatingInsight}
                  >
                    <SelectTrigger id="transformation-select" className="flex-1">
                      <SelectValue placeholder={t('sources.selectTransformation')} />
                    </SelectTrigger>
                    <SelectContent>
                      {transformations.map((trans) => (
                        <SelectItem key={trans.id} value={trans.id}>
                          {trans.title || trans.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    size="sm"
                    onClick={createInsight}
                    disabled={!selectedTransformation || creatingInsight}
                  >
                    {creatingInsight ? (
                      <>
                        <LoadingSpinner className="me-2 h-3 w-3" />
                        {t('common.creating')}
                      </>
                    ) : (
                      <>
                        <Plus className="me-2 h-4 w-4" />
                        {t('common.create')}
                      </>
                    )}
                  </Button>
                </div>
              </div>

              {/* Insights List */}
              {loadingInsights ? (
                <div className="flex items-center justify-center py-8">
                  <LoadingSpinner />
                </div>
              ) : insights.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground">
                  <Lightbulb className="h-12 w-12 mx-auto mb-3 opacity-40" />
                  <p className="text-sm">{t('sources.noInsightsYet')}</p>
                  <p className="text-xs mt-1">{t('sources.createFirstInsight')}</p>
                </div>
              ) : (
                <div className="divide-y divide-border">
                  {insights.map((insight) => (
                    <div key={insight.id} className="py-4">
                      <div className="flex items-center gap-2">
                        <span className="h-1.5 w-1.5 rounded-full bg-teal" aria-hidden="true" />
                        <span className="text-xs font-medium uppercase tracking-wide text-teal">
                          {insight.insight_type}
                        </span>
                      </div>
                      <p className="mt-2 text-sm text-muted-foreground">
                        {markdownPreview(insight.content, 180)}
                      </p>
                      <div className="mt-3 flex justify-end gap-2">
                        <Button size="sm" variant="outline" onClick={() => setSelectedInsight(insight)}>
                          {t('sources.viewInsight')}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setInsightToDelete(insight.id)}
                          className="text-destructive hover:text-destructive"
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </TabsContent>

          <TabsContent value="details" className="mt-5">
            <section className="space-y-5">
              <h3 className="text-[15.5px] font-medium">{t('sources.details')}</h3>
              <div className="space-y-5">
                {/* Embedding Alert */}
                {!source.embedded && (
                  <Alert>
                    <AlertCircle className="h-4 w-4" />
                    <AlertTitle>
                      {t('sources.notEmbeddedAlert')}
                    </AlertTitle>
                    <AlertDescription>
                      {t('sources.notEmbeddedDesc')}
                      <div className="mt-3">
                        <Button
                          onClick={handleEmbedContent}
                          disabled={isEmbedding}
                          size="sm"
                        >
                          <Database className="me-2 h-4 w-4" />
                          {isEmbedding ? t('sources.embedding') : t('sources.embedContent')}
                        </Button>
                      </div>
                    </AlertDescription>
                  </Alert>
                )}

                {/* Source Information */}
                <div className="space-y-4">
                  {source.asset?.url && (
                    <div>
                      <h3 className="mb-2 text-sm font-medium">{t('common.url')}</h3>
                      <div className="flex items-center gap-2">
                        <code className="flex-1 rounded bg-muted px-2 py-1 text-sm">
                          {source.asset.url}
                        </code>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleCopyUrl}
                        >
                          {copied ? (
                            <CheckCircle className="h-4 w-4" />
                          ) : (
                            <Copy className="h-4 w-4" />
                          )}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleOpenExternal}
                          disabled={!externalHref}
                        >
                          <ExternalLink className="h-4 w-4" />
                        </Button>
                      </div>
                    </div>
                  )}

                  {source.asset?.file_path && (
                    <div className="space-y-2">
                      <h3 className="text-sm font-medium">{t('sources.uploadedFile')}</h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <code className="rounded bg-muted px-2 py-1 text-sm">
                          {source.asset.file_path}
                        </code>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={handleDownloadFile}
                          disabled={isDownloadingFile || fileAvailable === false}
                        >
                          <Download className="me-2 h-4 w-4" />
                          {fileAvailable === false
                            ? t('sources.fileUnavailable')
                            : isDownloadingFile
                              ? t('sources.preparing')
                              : t('common.download')}
                        </Button>
                      </div>
                      {fileAvailable === false ? (
                        <p className="text-xs text-muted-foreground">
                          {t('sources.fileUnavailableDesc')}
                        </p>
                      ) : null}
                    </div>
                  )}

                  {source.topics && source.topics.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-sm font-medium">{t('sources.topics')}</h3>
                      <div className="flex flex-wrap gap-2">
                        {source.topics.map((topic, idx) => (
                          <Badge key={idx} variant="outline">
                            {topic}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                {/* Metadata */}
                <div className="border-t border-border pt-5">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-medium">{t('sources.metadata')}</h3>
                    <div className="flex items-center gap-2">
                      <Database className="h-3.5 w-3.5 text-muted-foreground" />
                      <Badge variant={source.embedded ? "default" : "secondary"} className="text-xs">
                        {source.embedded ? t('sources.embedded') : t('sources.notEmbedded')}
                      </Badge>
                    </div>
                  </div>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium text-muted-foreground">{t('common.created_label')}</p>
                      <p className="text-sm">
                        {formatDistanceToNow(new Date(source.created), {
                          addSuffix: true,
                          locale: getDateLocale(language)
                        })}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(source.created, language)}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-medium text-muted-foreground">{t('common.updated_label')}</p>
                      <p className="text-sm">
                        {formatDistanceToNow(new Date(source.updated), {
                          addSuffix: true,
                          locale: getDateLocale(language)
                        })}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatDateTime(source.updated, language)}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* Notebook Associations */}
            <NotebookAssociations
              sourceId={sourceId}
              currentNotebookIds={source.notebooks || []}
              onSave={() => void refetchSource()}
            />
          </TabsContent>
        </Tabs>
      </div>

      <SourceInsightDialog
        open={Boolean(selectedInsight)}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedInsight(null)
          }
        }}
        insight={selectedInsight ?? undefined}
        onDelete={async (insightId) => {
          try {
            await insightsApi.delete(insightId)
            toast.success(t('common.success'))
            setSelectedInsight(null)
            await fetchInsights()
          } catch (err) {
            console.error('Failed to delete insight:', err)
            toast.error(t('common.error'))
          }
        }}
      />

      <AlertDialog open={!!insightToDelete} onOpenChange={() => setInsightToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('sources.deleteInsight')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('sources.deleteInsightConfirm')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deletingInsight}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction asChild>
              <Button
                onClick={handleDeleteInsight}
                disabled={deletingInsight}
                variant="destructive"
              >
                {deletingInsight ? t('common.deleting') : t('common.delete')}
              </Button>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
