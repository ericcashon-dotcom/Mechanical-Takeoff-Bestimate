/**
 * Pointer, wheel and keyboard routing (docs/ARCHITECTURE.md 9.11).
 *
 * `InputRouter` is the rule itself, with no DOM: it is fed events and drives an
 * `InputTarget` (the engine). `bindInput` attaches it to the canvas host. Every fact below
 * was shown by the viewer spike and repeated by the Stage 1a gate inside the pinned
 * Electron, Linux, synthetic input [CV B6; 9.1]:
 *
 *  - the wheel listener is NOT passive and always prevents the default, so the page never
 *    scrolls and a pinch (Ctrl + wheel) never zooms the whole interface;
 *  - no `pointerdown` is ever default-prevented, for any button: that suppresses the
 *    compatibility `mousedown`, which is where middle-click autoscroll is cancelled and
 *    where the click count is;
 *  - every drag captures the pointer, and `pointercancel` / `lostpointercapture` end it;
 *  - every position comes from a `PointerEvent` (`clientX/Y` minus the host's
 *    `getBoundingClientRect()`), unrounded; mouse events give whole pixels and are never
 *    read for a position;
 *  - a tool's press is delivered from the compatibility `mousedown`, for its `detail` (the
 *    click count), with the position of the `pointerdown` just before it.
 *
 * Nothing is drawn here: handlers change state and the engine marks layers dirty (9.4).
 */
import { screenToSheet } from '../core/index';
import type { Point, Size, View } from '../core/index';
import type { Tool } from './tools/tool';

export interface ToolPointerEvent {
  /**
   * CSS px from the canvas host's top-left: PointerEvent.clientX/Y minus the host's
   * getBoundingClientRect(), unrounded. Never taken from mouse, click or dblclick events or
   * MouseEvent.offsetX, which Chromium gives in whole pixels.
   */
  readonly screen: Point;
  /** Sheet px (unrotated level 0): screenToSheet of that unrounded `screen`, exact. */
  readonly sheet: Point;
  /** As PointerEvent.button. */
  readonly button: number;
  readonly buttons: number;
  readonly modifiers: { readonly shift: boolean; readonly ctrl: boolean; readonly alt: boolean; readonly meta: boolean };
  /**
   * The click count Chromium gives this press: MouseEvent.detail of its compatibility
   * mousedown. Not PointerEvent.detail, which is always 0.
   */
  readonly clickCount: number;
  readonly pointerType: string;
  readonly timeStamp: number;
}

// ---- wheel constants: CHOSEN, to be tuned on Windows hardware (no Windows delta was measured, 9.11) ----

/** The zoom factor of one wheel event is exp(-deltaY x this): a 100 px notch is about x1.16 / x0.86. */
export const WHEEL_ZOOM_PER_PX = 0.0015;
/** Ctrl + wheel (touchpad pinch, Ctrl + mouse wheel) delivers small deltas: a larger gain. */
export const WHEEL_CTRL_GAIN = 5;
/** `deltaMode` 1 (lines) and 2 (pages), in pixels. */
export const WHEEL_LINE_PX = 40;
export const WHEEL_PAGE_PX = 800;
/** The normalised delta of one event is clamped to this, so one event zooms by at most about x1.57. */
export const WHEEL_MAX_DELTA_PX = 300;

/** The zoom factor of one wheel event. */
export function wheelZoomFactor(e: { readonly deltaY: number; readonly deltaMode: number; readonly ctrlKey: boolean }): number {
  let dy = e.deltaY * (e.deltaMode === 1 ? WHEEL_LINE_PX : e.deltaMode === 2 ? WHEEL_PAGE_PX : 1);
  if (e.ctrlKey) dy *= WHEEL_CTRL_GAIN;
  if (!Number.isFinite(dy)) return 1;
  dy = Math.max(-WHEEL_MAX_DELTA_PX, Math.min(WHEEL_MAX_DELTA_PX, dy));
  return Math.exp(-dy * WHEEL_ZOOM_PER_PX);
}

// ---- the events, as far as the router reads them (DOM events have these members) ----

export interface PointerLike {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly pointerType: string;
  readonly timeStamp: number;
  getCoalescedEvents?(): readonly PointerLike[];
}
export interface MouseLike {
  readonly button: number;
  /** The click count. */
  readonly detail: number;
  preventDefault(): void;
}
export interface WheelLike {
  readonly clientX: number;
  readonly clientY: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  preventDefault(): void;
}
export interface KeyLike {
  readonly code: string;
  readonly repeat: boolean;
  preventDefault(): void;
}

/** What the router drives: the engine. */
export interface InputTarget {
  /** The host's `getBoundingClientRect()`: left and top, CSS px, unrounded. */
  hostOrigin(): { readonly left: number; readonly top: number };
  /** The view and viewport, or null while no sheet is shown or the host has no size. */
  viewState(): { readonly view: View; readonly viewport: Size } | null;
  /** Moves the content by a pointer delta, CSS px. */
  panBy(dx: number, dy: number): void;
  /** Zooms about a screen point (CSS px from the host's top-left). */
  zoomAt(screen: Point, factor: number): void;
  /** The active tool, or null when there is none or tools get no events (takeoff hidden, 9.14). */
  activeTool(): Tool | null;
  setPointerCapture(pointerId: number): void;
  releasePointerCapture(pointerId: number): void;
  /** What the cursor over the canvas shows: the tool's, an open hand (Space held) or a closed hand (panning). */
  setCursorMode(mode: 'tool' | 'grab' | 'grabbing'): void;
  /** The pointer is at this screen point now (null: it left the canvas). */
  pointerAt(screen: Point | null): void;
  /** False while the keyboard belongs to a text box or a dialog (section 10, "Where keys act"). */
  keysAllowed(): boolean;
}

interface PointerSample {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
  readonly button: number;
  readonly buttons: number;
  readonly modifiers: ToolPointerEvent['modifiers'];
  readonly pointerType: string;
  readonly timeStamp: number;
}

function sample(e: PointerLike): PointerSample {
  return {
    pointerId: e.pointerId,
    clientX: e.clientX,
    clientY: e.clientY,
    button: e.button,
    buttons: e.buttons,
    modifiers: { shift: e.shiftKey, ctrl: e.ctrlKey, alt: e.altKey, meta: e.metaKey },
    pointerType: e.pointerType,
    timeStamp: e.timeStamp,
  };
}

/** A wheel event's own position is in whole pixels; the last pointer position is used instead when it is this close. */
const WHEEL_POINTER_SLACK_PX = 1.5;

export class InputRouter {
  readonly #target: InputTarget;
  #pan: { pointerId: number; x: number; y: number } | null = null;
  #space = false;
  /**
   * Space is down on the keyboard, whether or not the one keyboard handler gave it to the
   * canvas (a focused button keeps its own Space). Only used so that a left press while
   * Space is held is never a tool's press: it pans instead.
   */
  #spaceDown = false;
  /** A press waiting for its compatibility mousedown. */
  #pending: PointerSample | null = null;
  /** A press the tool was given, until its release. */
  #press: { pointerId: number; button: number; clickCount: number } | null = null;
  /** Where the pointer was last seen over the host. */
  #last: PointerSample | null = null;
  /** Counts, for the test hook. */
  readonly stats = { wheels: 0, toolDowns: 0, pans: 0, coalescedMax: 0 };

  constructor(target: InputTarget) {
    this.#target = target;
  }

  get panning(): boolean {
    return this.#pan !== null;
  }
  get spaceHeld(): boolean {
    return this.#space;
  }

  #screenOf(s: { readonly clientX: number; readonly clientY: number }): Point {
    const origin = this.#target.hostOrigin();
    return { x: s.clientX - origin.left, y: s.clientY - origin.top };
  }

  /** The event a tool gets: the position converted ONCE to sheet coordinates, with the view of this moment. */
  #toolEvent(s: PointerSample, clickCount: number, overrides?: { readonly button?: number; readonly buttons?: number }): ToolPointerEvent | null {
    const state = this.#target.viewState();
    if (state === null) return null;
    const screen = this.#screenOf(s);
    return {
      screen,
      sheet: screenToSheet(state.view, state.viewport, screen),
      button: overrides?.button ?? s.button,
      buttons: overrides?.buttons ?? s.buttons,
      modifiers: s.modifiers,
      clickCount,
      pointerType: s.pointerType,
      timeStamp: s.timeStamp,
    };
  }

  pointerDown(e: PointerLike): void {
    const s = sample(e);
    this.#last = s;
    this.#target.pointerAt(this.#screenOf(s));
    if (this.#pan !== null) return;
    if (e.button === 1 || (e.button === 0 && (this.#space || this.#spaceDown))) {
      // Navigation: never reaches the tool. NOT default-prevented (see the header).
      this.#pan = { pointerId: e.pointerId, x: e.clientX, y: e.clientY };
      this.#pending = null;
      this.#target.setPointerCapture(e.pointerId);
      this.#target.setCursorMode('grabbing');
      this.stats.pans++;
      return;
    }
    if (this.#target.activeTool() === null) return;
    this.#target.setPointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      // A touch has no compatibility mousedown at this moment; it counts as a single press.
      this.#deliverDown(s, 1);
      return;
    }
    this.#pending = s;
  }

  /** The compatibility mousedown: cancels middle-click autoscroll, and carries the click count of the press. */
  mouseDown(e: MouseLike): void {
    if (e.button === 1) {
      e.preventDefault();
      return;
    }
    const pending = this.#pending;
    if (pending?.button !== e.button) return;
    this.#pending = null;
    this.#deliverDown(pending, e.detail);
  }

  #deliverDown(s: PointerSample, clickCount: number): void {
    const tool = this.#target.activeTool();
    const event = this.#toolEvent(s, clickCount);
    if (tool === null || event === null) return;
    this.#press = { pointerId: s.pointerId, button: s.button, clickCount };
    this.stats.toolDowns++;
    tool.onPointerDown?.(event);
  }

  auxClick(e: MouseLike): void {
    if (e.button === 1) e.preventDefault();
  }

  contextMenu(e: { preventDefault(): void }): void {
    e.preventDefault();
  }

  pointerMove(e: PointerLike): void {
    // The LAST coalesced sample: under load one event carries many [CV B6].
    const coalesced = e.getCoalescedEvents?.() ?? [];
    if (coalesced.length > this.stats.coalescedMax) this.stats.coalescedMax = coalesced.length;
    const s = sample(coalesced.at(-1) ?? e);
    this.#last = s;
    const pan = this.#pan;
    if (pan?.pointerId === s.pointerId) {
      const dx = s.clientX - pan.x;
      const dy = s.clientY - pan.y;
      pan.x = s.clientX;
      pan.y = s.clientY;
      if (dx !== 0 || dy !== 0) this.#target.panBy(dx, dy);
      this.#target.pointerAt(this.#screenOf(s));
      return;
    }
    this.#target.pointerAt(this.#screenOf(s));
    const tool = this.#target.activeTool();
    if (tool?.onPointerMove === undefined) return;
    const event = this.#toolEvent(s, this.#press?.clickCount ?? 0);
    if (event !== null) tool.onPointerMove(event);
  }

  pointerUp(e: PointerLike): void {
    const s = sample(e);
    this.#last = s;
    if (this.#pan?.pointerId === e.pointerId) {
      this.#endPan();
      this.#target.releasePointerCapture(e.pointerId);
      this.viewChanged();
      return;
    }
    const press = this.#press;
    if (press?.pointerId === e.pointerId && press.button === e.button) {
      this.#press = null;
      this.#target.releasePointerCapture(e.pointerId);
      const tool = this.#target.activeTool();
      const event = this.#toolEvent(s, press.clickCount);
      if (tool?.onPointerUp !== undefined && event !== null) tool.onPointerUp(event);
      return;
    }
    if (this.#pending?.pointerId === e.pointerId) {
      this.#pending = null;
      this.#target.releasePointerCapture(e.pointerId);
    }
  }

  /** `pointercancel` and `lostpointercapture` end any gesture. */
  pointerLost(e: { readonly pointerId: number }): void {
    if (this.#pan?.pointerId === e.pointerId) this.#endPan();
    if (this.#press?.pointerId === e.pointerId) this.#press = null;
    if (this.#pending?.pointerId === e.pointerId) this.#pending = null;
  }

  pointerLeave(): void {
    if (this.#pan !== null || this.#press !== null) return;
    this.#last = null;
    this.#target.pointerAt(null);
  }

  wheel(e: WheelLike): void {
    // Always: a passive listener let the page scroll and a pinch zoom the whole interface.
    e.preventDefault();
    this.stats.wheels++;
    if (this.#target.viewState() === null) return;
    // About the cursor. The wheel event's own position is in whole pixels; the pointer's is not.
    const last = this.#last;
    const near = last !== null && Math.abs(last.clientX - e.clientX) <= WHEEL_POINTER_SLACK_PX && Math.abs(last.clientY - e.clientY) <= WHEEL_POINTER_SLACK_PX;
    this.#target.zoomAt(this.#screenOf(near ? last : e), wheelZoomFactor(e));
    this.viewChanged();
  }

  /**
   * A key press handed over by the window's one keyboard handler (section 10, "Where keys
   * act"); the engine listens to no `keydown` itself. Only Space is the engine's: true when it
   * was used (auto-repeats included, which change nothing).
   */
  keyDown(e: KeyLike): boolean {
    if (e.code !== 'Space' || !this.#target.keysAllowed()) return false;
    e.preventDefault();
    // Auto-repeat is ignored.
    if (e.repeat || this.#space) return true;
    this.#space = true;
    if (this.#pan === null) this.#target.setCursorMode('grab');
    return true;
  }

  /**
   * Space went down anywhere in the window (not in a text box or under a dialog). It does not
   * make Space the canvas's: that is `keyDown`, through the one keyboard handler. It only
   * makes sure a left press while Space is held pans and never reaches the tool.
   */
  spaceSeen(): void {
    this.#spaceDown = true;
  }

  keyUp(e: KeyLike): void {
    if (e.code === 'Space') this.#spaceDown = false;
    if (e.code !== 'Space' || !this.#space) return;
    // Also the key-up: Space released over a focused button would press it.
    e.preventDefault();
    this.#space = false;
    if (this.#pan === null) this.#target.setCursorMode('tool');
  }

  /** The window lost the focus: Space is no longer held, and a pan in progress ends. */
  windowBlur(): void {
    this.#space = false;
    this.#spaceDown = false;
    this.#pending = null;
    const pan = this.#pan;
    if (pan !== null) {
      this.#endPan();
      this.#target.releasePointerCapture(pan.pointerId);
    } else {
      this.#target.setCursorMode('tool');
    }
  }

  #endPan(): void {
    this.#pan = null;
    this.#target.setCursorMode(this.#space ? 'grab' : 'tool');
  }

  /**
   * The view changed under a resting pointer (wheel, pan, a button): the tool is told where
   * the pointer is now in sheet coordinates, as a plain move with no button, so that a
   * preview keeps ending at the pointer. The navigation gesture itself never reaches the tool.
   */
  viewChanged(): void {
    const last = this.#last;
    if (last === null) return;
    this.#target.pointerAt(this.#screenOf(last));
    if (this.#pan !== null) return;
    const tool = this.#target.activeTool();
    if (tool?.onPointerMove === undefined) return;
    const event = this.#press === null ? this.#toolEvent(last, 0, { button: -1, buttons: 0 }) : this.#toolEvent(last, this.#press.clickCount, { button: -1 });
    if (event !== null) tool.onPointerMove(event);
  }
}

/** True while the keyboard belongs to a text box or an open dialog (section 10, "Where keys act"). */
export function keyboardIsElsewhere(doc: Document): boolean {
  const active = doc.activeElement;
  if (active instanceof HTMLElement) {
    if (active.isContentEditable) return true;
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  }
  return doc.querySelector('dialog[open]') !== null;
}

/**
 * Attaches a router to the canvas host (and, for the end of a Space press and for blur, to the
 * window). The press of Space is not listened to here: it reaches `InputRouter.keyDown` through
 * `Engine.keyDown`, from the window's one keyboard handler. Returns the function that detaches it.
 */
export function bindInput(host: HTMLElement, router: InputRouter): () => void {
  const stop = new AbortController();
  const on = { signal: stop.signal };
  host.addEventListener('wheel', (e) => router.wheel(e), { passive: false, signal: stop.signal });
  host.addEventListener('pointerdown', (e) => router.pointerDown(e), on);
  host.addEventListener('mousedown', (e) => router.mouseDown(e), on);
  host.addEventListener('auxclick', (e) => router.auxClick(e), on);
  host.addEventListener('contextmenu', (e) => router.contextMenu(e), on);
  host.addEventListener('pointermove', (e) => router.pointerMove(e), on);
  host.addEventListener('pointerup', (e) => router.pointerUp(e), on);
  host.addEventListener('pointercancel', (e) => router.pointerLost(e), on);
  host.addEventListener('lostpointercapture', (e) => router.pointerLost(e), on);
  host.addEventListener('pointerleave', () => router.pointerLeave(), on);
  const win = host.ownerDocument.defaultView;
  win?.addEventListener('keyup', (e) => router.keyUp(e), on);
  // Only notes that Space is down (see `InputRouter.spaceSeen`); it decides nothing about the key.
  win?.addEventListener(
    'keydown',
    (e) => {
      if (e.code === 'Space' && !keyboardIsElsewhere(host.ownerDocument)) router.spaceSeen();
    },
    { capture: true, signal: stop.signal },
  );
  win?.addEventListener('blur', () => router.windowBlur(), on);
  return () => stop.abort();
}
