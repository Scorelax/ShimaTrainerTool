// Text put into an HTML template as text: a name or note a player typed (a nickname, a comment, a custom item, a
// trainer's name) shows as written, never as markup on anyone's screen. Where an element is made in code, set its
// textContent instead.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
