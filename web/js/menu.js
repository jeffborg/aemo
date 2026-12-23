// The menu in the header.
export function attachMenu(button, panel) {
  const toggle = (open) => {
    panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => toggle(panel.hidden));
  document.addEventListener('pointerdown', (event) => {
    if (!panel.contains(event.target) && !button.contains(event.target)) toggle(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden) return;
    toggle(false);
    button.focus();
  });
  window.addEventListener('hashchange', () => toggle(false));
  panel.addEventListener('click', (event) => {
    if (event.target.closest('a')) toggle(false); // already on that page, so the hash stays put
  });

  for (const input of panel.querySelectorAll('[name=theme]')) {
    input.checked = input.value === window.theme.get();
    input.addEventListener('change', () => window.theme.set(input.value));
  }
}
