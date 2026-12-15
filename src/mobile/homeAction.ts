export function consumeHomeAction() {
  const url = new URL(window.location.href);
  const action = url.searchParams.get('open');
  if (!action || url.searchParams.has('overlay')) return null;
  url.searchParams.delete('open');
  window.history.replaceState(window.history.state, '', url.href);
  return action;
}
