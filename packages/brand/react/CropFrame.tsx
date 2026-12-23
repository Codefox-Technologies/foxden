"use client";

import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { cx } from './cx';
import { Segmented } from './Filter';
import { Slider } from './Slider';
import { useLocale } from './locale';
import { cropArea, cropKey, CROP_ZOOM_MAX, moveBy, settle, type CropArea, type CropPlace, type CropShape } from './crop-state';

export type { CropArea, CropShape } from './crop-state';

interface CropFrameProps extends Omit<ComponentProps<'div'>, 'children' | 'onChange'> {
  /** The picture's address. */
  src: string;
  /** The picture's name or alternative text: the frame is named after it. */
  label: string;
  /** The picture's own width in pixels, so the frame keeps its shape exactly. */
  width: number;
  /** The picture's own height in pixels. */
  height: number;
  /** The shapes to choose from, in order; the first is chosen at first. One shape draws no choice. */
  shapes: readonly CropShape[];
  /** Called with the part kept (fractions of the picture) and the shape's id, on every change and once at first. */
  onAreaChange: (area: CropArea, shape: string) => void;
}

/**
 * A frame of a fixed shape over a picture, to choose the part kept: dragged with a pointer or a finger, moved with the
 * arrow keys, sized with plus and minus or the slider. It only says which part; cutting the picture is the product's
 * (on its server, so the original stays as it was). No free-form handles: a frame takes only the shapes it is given.
 */
export function CropFrame({ src, label, width, height, shapes, onAreaChange, className, ...props }: CropFrameProps) {
  const m = useLocale().messages.media;
  const helpId = useId();
  const stage = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; place: CropPlace } | null>(null);
  const [shapeId, setShapeId] = useState(shapes[0]?.id ?? '');
  const [place, setPlace] = useState<CropPlace>({ cx: 0.5, cy: 0.5, zoom: 1 });
  const ratio = (shapes.find(s => s.id === shapeId) ?? shapes[0])?.ratio ?? width / height;
  const area = cropArea(width, height, ratio, place);
  const report = useRef(onAreaChange);
  report.current = onAreaChange;
  useEffect(() => { report.current(area, shapeId); }, [area.x, area.y, area.width, area.height, shapeId]);

  const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
  return <div {...props} className={cx('fx-crop', className)}>
    {shapes.length > 1 && <Segmented label={m.cropShape} size="sm" value={shapeId} onValueChange={(v: string) => { setShapeId(v); setPlace(p => ({ ...p, zoom: 1 })); }} options={shapes.map(s => ({ value: s.id, label: s.label }))} />}
    <div ref={stage} className="fx-crop-stage" style={{ aspectRatio: `${width} / ${height}`, width: `min(100%, calc(60vh * ${(width / height).toFixed(4)}))` }}>
      <img src={src} alt="" draggable={false} />
      <div
        className="fx-crop-frame"
        role="group"
        tabIndex={0}
        aria-roledescription="crop frame"
        aria-label={m.cropFrame(label)}
        aria-describedby={helpId}
        style={{ left: pct(area.x), top: pct(area.y), width: pct(area.width), height: pct(area.height) }}
        onKeyDown={event => {
          const next = cropKey(width, height, ratio, place, event.key, event.shiftKey);
          if (!next) return;
          event.preventDefault();
          setPlace(next);
        }}
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, place: settle(width, height, ratio, place) };
        }}
        onPointerMove={event => {
          const box = stage.current?.getBoundingClientRect();
          if (!drag.current || !box?.width || !box.height) return;
          setPlace(moveBy(width, height, ratio, drag.current.place, (event.clientX - drag.current.x) / box.width, (event.clientY - drag.current.y) / box.height));
        }}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
      />
    </div>
    <p id={helpId} className="fx-crop-help">{m.cropKeysHelp}</p>
    <Slider label={m.cropSize} size="sm" min={1} max={CROP_ZOOM_MAX} step={0.05} showValue={false} value={place.zoom} onValueChange={zoom => setPlace(p => settle(width, height, ratio, { ...p, zoom }))} />
  </div>;
}
