import type { ComponentProps, ReactNode } from 'react';
import { cx } from './cx';

/** One picture to choose: its address, its name, and a line under it (its size, when it was added). */
export interface GridImage {
  id: string;
  src: string;
  /** The picture's name: its alternative text and its button's accessible name. */
  label: string;
  detail?: ReactNode;
}

/** A picture not made yet: what it would show, in words, and the one thing to do about it (make it). */
export interface GridIdea {
  id: string;
  /** What the picture would show. */
  words: ReactNode;
  /** The tile's one action, such as a Make it button. */
  action: ReactNode;
}

interface ImageGridProps extends Omit<ComponentProps<'ul'>, 'children' | 'onSelect'> {
  /** Accessible name of the grid, such as "Your pictures". */
  label: string;
  /** The pictures, drawn in this order: newest first, as a library of uploads usually wants. */
  images: readonly GridImage[];
  /** Called with the picture pressed. */
  onPick: (image: GridImage) => void;
  /** The picture already chosen, or the pictures (a post's several), marked as pressed. */
  selected?: string | readonly string[] | null;
  /**
   * Pictures suggested but not made yet, drawn first as dashed tiles with their words in place of a picture and their
   * one action (a studio's picture ideas, say).
   */
  ideas?: readonly GridIdea[];
  /** The word over each idea's words; "Picture idea" by default. */
  ideaLabel?: ReactNode;
}

/**
 * Pictures to choose from, as square tiles that keep each picture's shape: a library of uploads beside an editor, a
 * cover to pick. Each tile is a button; the chosen one is marked. Server-renderable: the product owns what pressing
 * does and where the pictures come from.
 */
export function ImageGrid({ label, images, onPick, selected, ideas, ideaLabel = 'Picture idea', className, ...props }: ImageGridProps) {
  return <ul {...props} className={cx('fx-image-grid', className)} aria-label={label}>
    {ideas?.map(idea => <li key={`idea:${idea.id}`}>
      <div className="fx-image-tile fx-image-idea">
        <span className="fx-image-tile-frame fx-image-idea-frame">
          <span className="fx-image-idea-label">{ideaLabel}</span>
          <span className="fx-image-idea-words">{idea.words}</span>
        </span>
        <span className="fx-image-idea-action">{idea.action}</span>
      </div>
    </li>)}
    {images.map(image => <li key={image.id}>
      <button type="button" className="fx-image-tile" aria-pressed={selected === undefined ? undefined : typeof selected === 'string' || selected === null ? selected === image.id : selected.includes(image.id)} onClick={() => onPick(image)}>
        <span className="fx-image-tile-frame"><img src={image.src} alt={image.label} loading="lazy" /></span>
        <span className="fx-image-tile-name">{image.label}</span>
        {image.detail != null && <span className="fx-image-tile-detail">{image.detail}</span>}
      </button>
    </li>)}
  </ul>;
}
