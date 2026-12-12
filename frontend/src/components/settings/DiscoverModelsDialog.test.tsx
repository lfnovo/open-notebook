import { render, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { DiscoverModelsDialog } from './DiscoverModelsDialog'
import type { Credential } from '@/lib/api/credentials'

// useTranslation is mocked globally in setup.ts (t returns the key string)

type Discovered = { name: string; provider: string; model_type?: string }

const mocks = vi.hoisted(() => ({
  registerMutate: vi.fn(),
  discovered: [] as Array<{ name: string; provider: string; model_type?: string }>,
}))

const openrouterModels: Discovered[] = [
  { name: 'openai/gpt-4o', provider: 'openrouter', model_type: 'language' },
  { name: 'openai/text-embedding-3-small', provider: 'openrouter', model_type: 'embedding' },
  { name: 'untyped/model', provider: 'openrouter' },
]

const ollamaModels: Discovered[] = [
  { name: 'llama3.2:latest', provider: 'ollama', model_type: 'language' },
  { name: 'nomic-embed-text:latest', provider: 'ollama', model_type: 'embedding' },
]

vi.mock('@/lib/hooks/use-credentials', () => ({
  useDiscoverModels: () => ({
    mutate: (_id: string, opts: { onSuccess: (r: { discovered: Discovered[] }) => void }) =>
      opts.onSuccess({ discovered: mocks.discovered }),
  }),
  useRegisterModels: () => ({ mutate: mocks.registerMutate, isPending: false }),
}))

vi.mock('@/lib/hooks/use-providers', () => ({
  useProviders: () => ({
    data: [
      { name: 'openrouter', modalities: ['language', 'embedding'] },
      { name: 'ollama', modalities: ['language', 'embedding'] },
    ],
  }),
}))

// Radix Select does not open in jsdom, so use a native select instead
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: {
    value: string
    onValueChange: (v: string) => void
    children: React.ReactNode
  }) => (
    <select data-testid="type-select" value={value} onChange={e => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
}))

const credential = {
  id: 'credential:1',
  provider: 'openrouter',
  modalities: ['language', 'embedding'],
} as unknown as Credential

const ollamaCredential = {
  id: 'credential:2',
  provider: 'ollama',
  modalities: ['language', 'embedding'],
} as unknown as Credential

const checkboxFor = (name: string) => {
  const label = screen.getByText(name).closest('label')
  if (!label) throw new Error(`no label found for ${name}`)
  return label.querySelector('input[type="checkbox"]') as HTMLInputElement
}

const switchType = (type: string) => {
  fireEvent.change(screen.getByTestId('type-select'), { target: { value: type } })
}

const clickAdd = () => {
  fireEvent.click(screen.getByRole('button', { name: /^common\.add \(/ }))
}

describe('DiscoverModelsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.discovered = openrouterModels
  })

  it('shows typed models only under their type and untyped under every type', () => {
    render(<DiscoverModelsDialog open onOpenChange={() => {}} credential={credential} />)

    expect(screen.getByText('openai/gpt-4o')).toBeInTheDocument()
    expect(screen.queryByText('openai/text-embedding-3-small')).not.toBeInTheDocument()
    expect(screen.getByText('untyped/model')).toBeInTheDocument()

    fireEvent.change(screen.getByTestId('type-select'), { target: { value: 'embedding' } })

    expect(screen.queryByText('openai/gpt-4o')).not.toBeInTheDocument()
    expect(screen.getByText('openai/text-embedding-3-small')).toBeInTheDocument()
    expect(screen.getByText('untyped/model')).toBeInTheDocument()
  })

  it('keeps a still-visible selection when the type changes and registers it with the new type', () => {
    render(<DiscoverModelsDialog open onOpenChange={() => {}} credential={credential} />)

    fireEvent.click(checkboxFor('untyped/model'))
    switchType('embedding')

    expect(checkboxFor('untyped/model')).toBeChecked()

    clickAdd()

    expect(mocks.registerMutate).toHaveBeenCalledTimes(1)
    expect(mocks.registerMutate).toHaveBeenCalledWith(
      {
        credentialId: 'credential:1',
        models: [{ name: 'untyped/model', provider: 'openrouter', model_type: 'embedding' }],
      },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    )
  })

  it('does not prune the selection on a type change when the list is not filtered by type', () => {
    mocks.discovered = ollamaModels
    render(<DiscoverModelsDialog open onOpenChange={() => {}} credential={ollamaCredential} />)

    fireEvent.click(checkboxFor('llama3.2:latest'))
    switchType('embedding')

    expect(checkboxFor('llama3.2:latest')).toBeChecked()
    expect(checkboxFor('nomic-embed-text:latest')).not.toBeChecked()

    clickAdd()

    expect(mocks.registerMutate).toHaveBeenCalledTimes(1)
    expect(mocks.registerMutate).toHaveBeenCalledWith(
      {
        credentialId: 'credential:2',
        models: [{ name: 'llama3.2:latest', provider: 'ollama', model_type: 'embedding' }],
      },
      expect.objectContaining({ onSuccess: expect.any(Function) })
    )
  })
})
