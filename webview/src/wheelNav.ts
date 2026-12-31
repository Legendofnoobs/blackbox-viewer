export type NavMode = 'auto' | 'mouse' | 'trackpad';

/**
 * Classifies a wheel event as a pan gesture (trackpad two-finger scroll) vs a zoom gesture
 * (mouse wheel ticks or pinch-to-zoom) using a short gesture lock so vertical trackpad
 * scrolls never flip into accidental zoom mid-gesture. Matches Code view behavior.
 */
export class WheelGestureClassifier {
  private navMode: NavMode = 'auto';
  private gestureUntil = 0;
  private gestureIsTrackpad = false;

  public setNavMode(mode: NavMode): void {
    this.navMode = mode;
  }

  public isTrackpadPan(e: WheelEvent): boolean {
    if (e.ctrlKey || e.metaKey) {
      return false;
    }
    if (this.navMode === 'trackpad') {
      return true;
    }
    if (this.navMode === 'mouse') {
      return false;
    }
    const now = performance.now();
    const isPixelMode = e.deltaMode === 0;
    const looksLikeTrackpad =
      isPixelMode &&
      (Math.abs(e.deltaX) > 0 ||
        (Math.abs(e.deltaY) > 0 && Math.abs(e.deltaY) < 40 && !Number.isInteger(e.deltaY)));
    let isPan: boolean;
    if (now < this.gestureUntil) {
      isPan = this.gestureIsTrackpad;
    } else {
      isPan = looksLikeTrackpad;
      this.gestureIsTrackpad = isPan;
    }
    this.gestureUntil = now + 140;
    return isPan;
  }
}
