'use client'

import { Controller, useForm, useWatch } from 'react-hook-form'
import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useCreateNote, useUpdateNote, useNote } from '@/lib/hooks/use-notes'
import { QUERY_KEYS } from '@/lib/api/query-client'
import { MarkdownEditor } from '@/components/ui/markdown-editor'
import { InlineEdit } from '@/components/common/InlineEdit'
import { cn } from "@/lib/utils";
import { useTranslation } from '@/lib/hooks/use-translation'
import { ContentUnavailable } from '@/components/common/ContentUnavailable'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { isNotFoundError } from '@/lib/utils/error-handler'
import type { ReferenceType } from '@/lib/utils/source-references'

const createNoteSchema = z.object({
  title: z.string().optional(),
  content: z.string().min(1, 'Content is required'),
})

type CreateNoteFormData = z.infer<typeof createNoteSchema>

interface NoteEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  notebookId: string
  note?: { id: string; title: string | null; content: string | null }
  /**
   * Wired into the preview, so a clicked citation opens its target. Omitted by
   * the URL-driven instance in `ModalProvider`: there the note *is* the
   * `?modal=note` target, and opening another modal would replace it and drop
   * unsaved edits. Without a handler the preview renders citations as inert
   * markers.
   */
  onReferenceClick?: (type: ReferenceType, id: string) => void
}

export function NoteEditorDialog({ open, onOpenChange, notebookId, note, onReferenceClick }: NoteEditorDialogProps) {
  const { t } = useTranslation()
  const createNote = useCreateNote()
  const updateNote = useUpdateNote()
  const queryClient = useQueryClient()
  const isEditing = Boolean(note)

  // Ensure note ID has 'note:' prefix for API calls
  const noteIdWithPrefix = note?.id
    ? (note.id.includes(':') ? note.id : `note:${note.id}`)
    : ''

  const {
    data: fetchedNote,
    isLoading: noteLoading,
    isError: noteError,
    error: noteFetchError,
  } = useNote(noteIdWithPrefix, { enabled: open && !!note?.id })
  // When editing, a failed fetch means we must not render the editor: the
  // note may have been deleted (dangling chat/ask references) and offering
  // an empty editor would invite ghost edits.
  const noteUnavailable = isEditing && noteError
  const isSaving = isEditing ? updateNote.isPending : createNote.isPending
  const {
    handleSubmit,
    control,
    formState: { errors, isDirty },
    reset,
    setValue,
  } = useForm<CreateNoteFormData>({
    resolver: zodResolver(createNoteSchema),
    defaultValues: {
      title: '',
      content: '',
    },
  })
  const watchTitle = useWatch({ control, name: 'title' })
  const [isEditorFullscreen, setIsEditorFullscreen] = useState(false)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)

  useEffect(() => {
    if (!open || !isDirty) return

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [open, isDirty])

  // Depend on the note's id and loaded values, not on the `note` object:
  // ModalProvider passes a new object on every render, and resetting on each
  // one would throw away what the user has typed. The id still resets the form
  // when another note opens, even one with the same title and content.
  const noteId = note?.id
  const source = fetchedNote ?? note
  const sourceTitle = source?.title ?? ''
  const sourceContent = source?.content ?? ''

  useEffect(() => {
    if (!open) {
      reset({ title: '', content: '' })
      return
    }

    reset({ title: sourceTitle, content: sourceContent })
  }, [open, noteId, sourceTitle, sourceContent, reset])

  useEffect(() => {
    if (!open) return

    const observer = new MutationObserver(() => {
      setIsEditorFullscreen(!!document.querySelector('.w-md-editor-fullscreen'))
    })
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [open])

  const onSubmit = async (data: CreateNoteFormData) => {
    if (note) {
      await updateNote.mutateAsync({
        id: noteIdWithPrefix,
        data: {
          // Send a cleared title as-is so the clear persists.
          title: data.title,
          content: data.content,
        },
      })
      // Only invalidate notebook-specific queries if we have a notebookId
      if (notebookId) {
        queryClient.invalidateQueries({ queryKey: QUERY_KEYS.notes(notebookId) })
      }
    } else {
      // Creating a note requires a notebookId
      if (!notebookId) {
        console.error('Cannot create note without notebook_id')
        return
      }
      await createNote.mutateAsync({
        title: data.title || undefined,
        content: data.content,
        note_type: 'human',
        notebook_id: notebookId,
      })
    }
    reset()
    closeEditor()
  }

  const closeEditor = () => {
    reset()
    setIsEditorFullscreen(false)
    setConfirmingDiscard(false)
    onOpenChange(false)
  }

  const requestClose = () => {
    if (isDirty) {
      setConfirmingDiscard(true)
      return
    }
    closeEditor()
  }

  return (
    <>
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) requestClose()
      }}
    >
      <DialogContent
        className={cn(
          "sm:max-w-3xl w-full h-[90vh] max-h-[90vh] overflow-hidden p-0 flex flex-col",
          isEditorFullscreen && "!max-w-screen !max-h-screen border-none w-screen h-screen"
        )}
        onInteractOutside={(event) => {
          if (isDirty) event.preventDefault()
        }}
      >
        <DialogTitle className="sr-only">
          {isEditing ? t('sources.editNote') : t('sources.createNote')}
        </DialogTitle>
        {noteUnavailable ? (
          <ContentUnavailable
            variant={isNotFoundError(noteFetchError) ? 'not-found' : 'error'}
            onClose={requestClose}
          />
        ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="flex flex-1 min-h-0 flex-col min-w-0">
          {isEditing && noteLoading ? (
            <div className="flex-1 flex items-center justify-center py-10">
              <span className="text-sm text-muted-foreground">{t('common.loading')}</span>
            </div>
          ) : (
            <>
              <div className="border-b px-6 py-4">
                <InlineEdit
                  id="note-title"
                  name="title"
                  value={watchTitle ?? ''}
                  onSave={(value) => setValue('title', value || '', { shouldDirty: true })}
                  placeholder={t('sources.addTitle')}
                  emptyText={t('sources.untitledNote')}
                  className="text-xl font-semibold"
                  inputClassName="text-xl font-semibold"
                />
              </div>

              <div className={cn(
                  "flex-1 min-h-0 overflow-y-auto",
                  !isEditorFullscreen && "px-6 py-4")
              }>
                <Controller
                  control={control}
                  name="content"
                  render={({ field }) => (
                    <MarkdownEditor
                      key={note?.id ?? 'new'}
                      textareaId="note-content"
                      value={field.value}
                      onChange={field.onChange}
                      onReferenceClick={onReferenceClick}
                      height={420}
                      placeholder={t('sources.writeNotePlaceholder')}
                      className={cn(
                          "w-full h-full min-h-[420px] overflow-hidden [&_.w-md-editor]:!static [&_.w-md-editor]:!w-full [&_.w-md-editor]:!h-full [&_.w-md-editor-content]:overflow-y-auto",
                          !isEditorFullscreen && "rounded-md border"
                      )}
                    />
                  )}
                />
                {errors.content && (
                  <p className="text-sm text-destructive mt-1">{errors.content.message}</p>
                )}
              </div>
            </>
          )}

          <div className="border-t px-6 py-4 flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={isSaving || (isEditing && noteLoading)}
            >
              {isSaving
                ? isEditing ? `${t('common.saving')}...` : `${t('common.creating')}...`
                : isEditing
                  ? t('sources.saveNote')
                  : t('sources.createNoteBtn')}
            </Button>
          </div>
        </form>
        )}
      </DialogContent>
    </Dialog>
    <ConfirmDialog
      open={confirmingDiscard}
      onOpenChange={setConfirmingDiscard}
      title={t('notebooks.unsavedNoteTitle')}
      description={t('notebooks.unsavedNoteDesc')}
      confirmText={t('notebooks.discardChanges')}
      confirmVariant="destructive"
      onConfirm={closeEditor}
    />
    </>
  )
}
