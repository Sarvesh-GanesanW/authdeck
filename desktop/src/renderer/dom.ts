/** The few functions the window builds its elements with. */
import type { Tone } from './format';

/** Shown in the PIN slots while pairing is closed: nothing secret, nothing stale. */
const CLOSED_PIN = '------';

export type Child = Node | string;

export interface Props {
  class?: string;
  attrs?: Record<string, string>;
  onClick?: (event: Event) => void;
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, children: Child[] = []): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  for (const [name, value] of Object.entries(props.attrs ?? {})) element.setAttribute(name, value);
  if (props.onClick) element.addEventListener('click', props.onClick);
  element.append(...children);
  return element;
}

/** Stable id so keyboard focus survives a re-render. */
export function key<T extends HTMLElement>(element: T, focusKey: string): T {
  element.dataset.focusKey = focusKey;
  return element;
}

/** A button with words is `btn`; `primary` fills the one button a view is for. */
export function button(label: Child[], props: Props & { focusKey: string }): HTMLButtonElement {
  return key(h('button', { ...props, class: `btn ${props.class ?? ''}`.trim(), attrs: { type: 'button', ...props.attrs } }, label), props.focusKey);
}

export function dot(tone: Tone): HTMLSpanElement {
  return h('span', { class: `dot ${tone}` });
}

export function pinDigits(pin: string | null): HTMLDivElement {
  const digits = [...(pin ?? CLOSED_PIN)].map((digit) => h('span', { class: 'digit' }, [digit]));
  const half = Math.ceil(digits.length / 2);
  const children = [...digits.slice(0, half), h('span', { class: 'gap' }), ...digits.slice(half)];
  const label = pin ? `PIN ${pin.slice(0, 3)} ${pin.slice(3)}` : 'No PIN: pairing is closed';
  return h('div', { class: pin ? 'pin' : 'pin closed', attrs: { role: 'group', 'aria-label': label } }, children);
}

/** The text field this is, or null for anything else. */
export function textField(element: Element | null): HTMLInputElement | null {
  return element?.tagName === 'INPUT' ? (element as HTMLInputElement) : null;
}
