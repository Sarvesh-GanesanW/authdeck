/**
 * The drawings of the window: the hills and contour lines of the app (app/src/ui/contours.ts), the
 * signs and the logo, as SVG elements. Colours come from classes in styles.css, so light and dark
 * need no second drawing. Screen readers skip all of them; the words beside them say the same.
 */
import { type Box, FLAG, FLAG_POLE, LAND_BOX, LARGE_HILL, LITTLE_HILL, MARK_BOX, MARK_PATHS, SIGN_AT, SIGN_BOX, WAY, hatching, heightOf, ring, signHill, viewBox } from '../../../app/src/ui/contours';
import { ICONS, type IconName } from './icons';

const SVG_NS = 'http://www.w3.org/2000/svg';

export function shape<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, children: Node[] = []): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  element.append(...children);
  return element;
}

function drawing(width: number, box: Box, className: string, children: Node[]): SVGSVGElement {
  return shape('svg', { width, height: heightOf(box, width), viewBox: viewBox(box), class: className, 'aria-hidden': 'true' }, children);
}

export function icon(name: IconName, size = 16): SVGSVGElement {
  return drawing(size, { x: 0, y: 0, w: 24, h: 24 }, 'icon', [shape('path', { d: ICONS[name] })]);
}

/** A small hill with a sign on its top: what a notice is about. */
export function signDrawing(name: IconName, size = 148): SVGSVGElement {
  const rings = signHill(name);
  // A line of one pixel, whatever the size of the drawing.
  const line = SIGN_BOX.w / size;
  return drawing(size, SIGN_BOX, 'art', [
    ...rings.map((points, i) => shape('path', { d: ring(points), class: `hill hill${i}`, 'stroke-width': line })),
    shape('path', { d: hatching(rings[0]!, rings[1]!), class: 'hatch', 'stroke-width': line * 0.8 }),
    shape('path', { d: ICONS[name], class: 'art-sign', transform: `translate(${SIGN_AT.x} ${SIGN_AT.y})` }),
  ]);
}

/** A piece of land with a marked way: 'empty' has reached the flag, 'wait' is still on its way. */
export function landDrawing(pose: 'empty' | 'wait', size = 236): SVGSVGElement {
  const line = LAND_BOX.w / size;
  const hills = (rings: typeof LARGE_HILL) => rings.map((points, i) => shape('path', { d: ring(points), class: `hill hill${i}`, 'stroke-width': line }));
  return drawing(size, LAND_BOX, 'art', [
    ...hills(LARGE_HILL),
    shape('path', { d: hatching(LARGE_HILL[0]!, LARGE_HILL[1]!), class: 'hatch', 'stroke-width': line * 0.8 }),
    ...hills(LITTLE_HILL),
    shape('path', { d: WAY, class: 'way', 'stroke-width': line * 1.7, 'stroke-dasharray': `0.1 ${line * 4.4}` }),
    ...(pose === 'wait'
      ? [shape('circle', { cx: 52, cy: 88, r: 4.4, class: 'way-stop', 'stroke-width': line * 1.7 })]
      : [
          shape('circle', { cx: 14, cy: 104, r: 4, class: 'way-stop', 'stroke-width': line * 1.7 }),
          shape('path', { d: FLAG_POLE, class: 'pole', 'stroke-width': line * 1.4 }),
          shape('path', { d: FLAG, class: 'flag' }),
        ]),
  ]);
}

/** The AuthDeck logo, back card first. */
export function logo(width: number): SVGSVGElement {
  return drawing(width, MARK_BOX, 'logo', [
    ...MARK_PATHS.map((d, i) => shape('path', { d, class: `logo${i}` })),
  ]);
}
