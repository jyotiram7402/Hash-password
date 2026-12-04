'use client'

import { KeyRound, Plus, Star, Upload } from 'lucide-react'
import type { SortMode } from '@/lib/vault/search'
import type { ItemLayout } from '@/lib/vault/settings'
import type { VaultItem } from '@/lib/vault/types'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Segmented } from '@/components/ui/segmented'
import { ItemRow } from '@/components/vault/item-row'
import { AddTile, ItemTile } from '@/components/vault/item-tile'

/** Short names for the sort tabs; the full names are in SORT_LABELS. */
const SORT_OPTIONS = [
  { value: 'updated' as const, label: 'Recent' },
  { value: 'name' as const, label: 'A–Z' },
  { value: 'created' as const, label: 'Newest' },
]

export interface ItemListProps {
  items: readonly VaultItem[]
  /** Everything in the vault, used to tell "empty vault" from "no matches". */
  totalCount: number
  query: string
  selectedId: string | null
  layout: ItemLayout
  sort: SortMode
  onSortChange: (mode: SortMode) => void
  onSelect: (item: VaultItem) => void
  onToggleFavorite: (item: VaultItem) => void
  onClearSearch: () => void
  onAdd: (type: 'login' | 'card' | 'note', title?: string) => void
  onImport: () => void
  isFavoritesFilter: boolean
}

export function ItemList({
  items,
  totalCount,
  query,
  selectedId,
  layout,
  sort,
  onSortChange,
  onSelect,
  onToggleFavorite,
  onClearSearch,
  onAdd,
  onImport,
  isFavoritesFilter,
}: ItemListProps) {
  if (totalCount === 0) {
    return (
      <EmptyState
        icon={<KeyRound className="size-6" />}
        title="Your vault is empty"
        description="Add your first login, or import passwords from your browser."
        actions={
          <>
            <Button variant="primary" onClick={() => onAdd('login')}>
              <Plus aria-hidden="true" className="size-4" />
              Add login
            </Button>
            <Button onClick={onImport}>
              <Upload aria-hidden="true" className="size-4" />
              Import from browser
            </Button>
          </>
        }
      />
    )
  }

  if (items.length === 0 && query.trim()) {
    return (
      <EmptyState
        title={`Nothing matches “${query.trim()}”.`}
        actions={
          <>
            <Button onClick={onClearSearch}>Clear search</Button>
            <Button variant="primary" onClick={() => onAdd('login', query.trim())}>
              Add “{query.trim()}” as a login
            </Button>
          </>
        }
      />
    )
  }

  if (items.length === 0 && isFavoritesFilter) {
    return (
      <EmptyState
        icon={<Star className="size-6" />}
        title="No favourites yet"
        description="Star an item to keep it here."
      />
    )
  }

  if (items.length === 0) {
    return <EmptyState title="Nothing here yet" description="No items match this filter." />
  }

  const searching = query.trim() !== ''

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-2.5">
        <p className="tabular text-sm text-ink-muted" aria-live="polite">
          {items.length} {items.length === 1 ? 'item' : 'items'}
          {searching ? ` matching “${query.trim()}”` : ''}
        </p>
        {/* Search results come back best match first, so sorting is put away while searching. */}
        {searching ? null : (
          <Segmented label="Sort items" value={sort} onChange={onSortChange} options={SORT_OPTIONS} />
        )}
      </div>

      {layout === 'grid' ? (
        <ul
          aria-label="Items"
          className="grid grid-cols-4 gap-x-3 gap-y-4 px-4 pt-1 pb-4 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] sm:gap-4"
        >
          {items.map((item) => (
            <ItemTile
              key={item.id}
              item={item}
              query={query}
              selected={item.id === selectedId}
              onSelect={onSelect}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
          <AddTile onAdd={() => onAdd('login', searching ? query.trim() : undefined)} />
        </ul>
      ) : (
        <ul aria-label="Items" className="hairline-y border-t border-line">
          {items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              query={query}
              selected={item.id === selectedId}
              onSelect={onSelect}
              onToggleFavorite={onToggleFavorite}
            />
          ))}
        </ul>
      )}
    </>
  )
}
