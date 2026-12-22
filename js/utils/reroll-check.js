// A d20 roll that may have to be rolled again before it counts -- Fortune's Favor (a Luck Point on a natural 1, the
// roller's choice) and Reality Weaver (another creature's reaction, its controller's call). The attack and save popups
// (target-picker.js, save-picker.js) ask here once the roll is entered; combat-wip.js supplies the check, which asks
// whoever decides and has the server spend the Luck Point or the reaction.
let _check = null;

/** `fn(roller, roll, kind)` -> a promise of a line to show ("Fortune's Favor: roll the d20 again") when the roll is to be
 * made again, or null when it stands. `kind` is 'attack' or 'save'. */
export function setRerollCheck(fn) { _check = typeof fn === 'function' ? fn : null; }

/** See setRerollCheck. Resolves to null when nothing is set, or when the check fails. */
export function rerollCheck(roller, roll, kind) {
  if (!_check || !roller || roll == null) return Promise.resolve(null);
  return Promise.resolve(_check(roller, roll, kind)).catch(() => null);
}
