/** Keep browser refresh keys from discarding a desktop document. */
export function preventDesktopRefresh(event: KeyboardEvent) {
  if (event.key === 'F5' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'r')) {
    event.preventDefault();
  }
}
