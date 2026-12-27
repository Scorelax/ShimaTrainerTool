// Keeps a popup clear of the on-screen keyboard. Phones and tablets lay the keyboard OVER the page without resizing it,
// so a popup centred on the screen ended up with its input -- and the line saying which dice to roll -- underneath. While
// a field in a centred full-screen popup has the focus, the popup's overlay is padded by whatever the keyboard covers
// (its box is then centred in what's left, and scrolls inside that if it's taller) and the field's label is brought into
// view. One listener for every popup in the app; imported for its side effect by main.js and dm-console.js.
//
// Padding, not a smaller overlay: popup-queue.js's blockingPopups counts a layer as a popup by the size it covers.
const FIELDS = 'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="color"]):not([type="file"])';
const MIN_KEYBOARD_PX = 100; // less than this is a browser bar, not a keyboard
const GAP_PX = 8;

const vv = window.visualViewport;
let _fitted = null; // { overlay, box, field, covered, was: [[element, property, inline value before]] }

/** The centred full-screen layer `field` sits in and its box, or null (a field on an ordinary page: the browser scrolls it). */
function _popupOf(field) {
  let box = field;
  for (let el = field.parentElement; el && el !== document.body; box = el, el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (cs.position === 'fixed') return cs.display === 'flex' && cs.alignItems === 'center' ? { overlay: el, box } : null;
  }
  return null;
}

function _restore() {
  if (!_fitted) return;
  _fitted.was.forEach(([el, prop, value]) => { el.style[prop] = value; });
  _fitted = null;
}

function _fit() {
  const field = document.activeElement;
  const popup = field?.matches?.(FIELDS) && field.offsetParent !== null ? _popupOf(field) : null;
  const rect = popup?.overlay.getBoundingClientRect();
  const covered = rect ? Math.round(rect.bottom - (vv.offsetTop + vv.height)) : 0;
  if (!popup || covered < MIN_KEYBOARD_PX || vv.scale > 1.05) { _restore(); return; } // (zoomed in: not the keyboard)
  const { overlay, box } = popup;
  if (_fitted && _fitted.overlay !== overlay) _restore();
  if (!_fitted) {
    const keep = (el, ...props) => props.map(p => [el, p, el.style[p]]);
    _fitted = { overlay, was: [...keep(overlay, 'boxSizing', 'paddingTop', 'paddingBottom'), ...keep(box, 'maxHeight', 'overflowY')] };
  }
  overlay.style.boxSizing = 'border-box';
  overlay.style.paddingTop = `${Math.max(0, Math.round(vv.offsetTop - rect.top))}px`;
  overlay.style.paddingBottom = `${covered}px`;
  box.style.maxHeight = `${Math.round(vv.height) - 2 * GAP_PX}px`;
  box.style.overflowY = 'auto';
  // Only when something changed: the player may scroll the popup by hand while the keyboard is up.
  if (_fitted.field === field && _fitted.covered === covered) return;
  Object.assign(_fitted, { field, covered });
  const label = field.labels?.[0] || field;
  const boxRect = box.getBoundingClientRect();
  if (field.getBoundingClientRect().bottom > boxRect.bottom - GAP_PX || label.getBoundingClientRect().top < boxRect.top) {
    box.scrollTop += label.getBoundingClientRect().top - boxRect.top - GAP_PX;
  }
}

if (vv) {
  vv.addEventListener('resize', _fit);
  vv.addEventListener('scroll', _fit);
  // The next step's field in a popup whose keyboard is already up; or the popup closed
  document.addEventListener('focusin', () => requestAnimationFrame(_fit));
  document.addEventListener('focusout', () => requestAnimationFrame(_fit));
}
