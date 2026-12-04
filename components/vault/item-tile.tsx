'use client'

import { CreditCard, Plus, Star, StickyNote } from 'lucide-react'
import { cn, splitHighlight } from '@/lib/utils'
import { hostOf } from '@/lib/security/url'
import type { VaultItem } from '@/lib/vault/types'
import { TILE_TEXT, tileColour } from '@/components/vault/monogram'
import { CopyButton } from '@/components/vault/copy-button'
import { itemSubtitle } from '@/components/vault/item-row'

/**
 * An item as a tile, for the grid view.
 *
 * Two shapes from one element, switched with breakpoints only:
 *  - phones: a square coloured icon with the first letter and the title under
 *    it, four to a row, like the home screen of a phone. A tap opens the item;
 *    star and copy live in the item's sheet.
 *  - tablets and up: a card with the title written large on its colour (the
 *    way other password managers show brand tiles, minus any fetched logo),
 *    the title and username underneath, and star and copy on the card.
 *
 * Nothing here is nested inside the main button: star and copy are siblings
 * laid over the card, so every control is a real, separately focusable button.
 */

// Bigger letters for shorter names, so "X" and "Amazon" both fill the tile.
const WORDMARK_SIZES = {
  short: 'text-2xl',
  medium: 'text-xl',
  long: 'text-base',
} as const

function wordmarkSize(title: string): keyof typeof WORDMARK_SIZES {
  const length = title.trim().length
  if (length <= 8) return 'short'
  if (length <= 16) return 'medium'
  return 'long'
}

// Room on the right of the card's text for the copy button, only when there is one.
const FOOTER_PADDING = {
  withCopy: 'sm:pr-12',
  plain: 'sm:pr-3',
} as const

export interface ItemTileProps {
  item: VaultItem
  query: string
  selected: boolean
  onSelect: (item: VaultItem) => void
  onToggleFavorite: (item: VaultItem) => void
}

export function ItemTile({ item, query, selected, onSelect, onToggleFavorite }: ItemTileProps) {
  const title = item.data.title
  const host = item.data.type === 'login' ? hostOf(item.data.url) : ''
  const password = item.data.type === 'login' ? item.data.password : undefined
  const favorite = item.data.favorite === true
  const letter = (title.trim()[0] ?? '?').toUpperCase()
  const TypeIcon =
    item.data.type === 'card' ? CreditCard : item.data.type === 'note' ? StickyNote : null

  return (
    <li className="relative">
      <button
        type="button"
        onClick={() => onSelect(item)}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'flex w-full flex-col items-center gap-1.5 rounded-panel text-center',
          'sm:items-stretch sm:gap-0 sm:overflow-hidden sm:border sm:bg-surface sm:text-left',
          'sm:transition-[box-shadow,transform] sm:duration-150 sm:hover:shadow-md motion-safe:sm:hover:-translate-y-0.5',
          selected ? 'sm:border-primary sm:ring-2 sm:ring-primary' : 'sm:border-line',
        )}
      >
        <span
          aria-hidden="true"
          style={{ backgroundColor: tileColour(host || title), color: TILE_TEXT }}
          className="relative flex aspect-square w-full items-center justify-center rounded-2xl sm:aspect-[16/10] sm:rounded-none"
        >
          {/* Phones: one big letter on a square icon. */}
          <span className="plate text-3xl sm:hidden">{letter}</span>
          {/* Larger screens: the whole name, wrapped to two lines at most. */}
          <span className="hidden w-full px-3 sm:block">
            <span
              className={cn(
                'plate line-clamp-2 break-words text-center leading-tight',
                WORDMARK_SIZES[wordmarkSize(title)],
              )}
            >
              {title}
            </span>
          </span>
          {TypeIcon ? (
            <TypeIcon className="absolute bottom-2 left-2 hidden size-4 opacity-80 sm:block" />
          ) : null}
        </span>

        <span
          className={cn(
            'block w-full min-w-0 sm:px-3 sm:py-2.5',
            password ? FOOTER_PADDING.withCopy : FOOTER_PADDING.plain,
          )}
        >
          <span className="block truncate text-xs font-medium text-ink sm:text-sm">
            {splitHighlight(title, query).map((run, index) =>
              run.match ? (
                <mark key={index} className="bg-transparent font-semibold text-safe">
                  {run.text}
                </mark>
              ) : (
                <span key={index}>{run.text}</span>
              ),
            )}
          </span>
          <span className="secret hidden truncate text-sm text-ink-muted sm:block">
            {itemSubtitle(item)}
          </span>
        </span>
      </button>

      {/* Quick actions on tablets and up. */}
      <button
        type="button"
        onClick={() => onToggleFavorite(item)}
        aria-pressed={favorite}
        aria-label={favorite ? `Remove ${title} from favourites` : `Add ${title} to favourites`}
        title={favorite ? 'Remove from favourites' : 'Add to favourites'}
        className="absolute top-2 right-2 hidden size-8 items-center justify-center rounded-full bg-surface/90 text-ink-muted shadow-sm transition-colors hover:text-ink active:bg-surface-2 sm:inline-flex pointer-coarse:size-11"
      >
        <Star aria-hidden="true" className={cn('size-4', favorite && 'fill-brass text-brass')} />
      </button>

      {password ? (
        <div className="absolute right-1.5 bottom-1.5 hidden sm:block">
          <CopyButton value={password} label="Password" size="sm" guarded />
        </div>
      ) : null}
    </li>
  )
}

/** The last tile in the grid: add a new login, the way the other tiles open one. */
export function AddTile({ onAdd }: { onAdd: () => void }) {
  return (
    <li className="flex">
      <button
        type="button"
        onClick={onAdd}
        className={cn(
          'flex w-full flex-col items-center gap-1.5 rounded-panel text-center text-ink-muted transition-colors hover:text-ink',
          'sm:min-h-40 sm:justify-center sm:gap-2 sm:border-2 sm:border-dashed sm:border-line-strong sm:hover:border-primary',
        )}
      >
        <span
          aria-hidden="true"
          className="flex aspect-square w-full items-center justify-center rounded-2xl border-2 border-dashed border-line-strong sm:aspect-auto sm:w-auto sm:rounded-none sm:border-0"
        >
          <Plus className="size-6" />
        </span>
        <span className="block w-full truncate text-xs font-medium sm:text-sm">
          <span className="sm:hidden">Add</span>
          <span className="hidden sm:inline">Add new login</span>
        </span>
      </button>
    </li>
  )
}
