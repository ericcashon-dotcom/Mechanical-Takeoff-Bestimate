/**
 * Copies text to the clipboard from a click. The program denies every permission request
 * (docs/ARCHITECTURE.md section 15), which rules out the asynchronous clipboard API, so
 * the copy goes through a selected text area: `box` when the text is already on screen in
 * one, otherwise a temporary one. Returns whether the browser reports the copy as done.
 */
export function copyText(text: string, box?: HTMLTextAreaElement | null): boolean {
  const area = box ?? document.createElement('textarea');
  const temporary = box === undefined || box === null;
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (temporary) {
    area.value = text;
    area.className = 'ptk-visually-hidden';
    area.readOnly = true;
    // Inside an open dialog when there is one: anything outside a modal dialog cannot be focused.
    (document.querySelector('dialog[open]') ?? document.body).append(area);
  }
  try {
    area.focus();
    area.select();
    // Deprecated in the standards, but the only copy that needs no permission.
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (temporary) area.remove();
    if (previous?.isConnected) previous.focus();
  }
}
