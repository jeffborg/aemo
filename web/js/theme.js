// Light, dark or whatever the device uses. A plain script in the head, so the page
// never flashes the wrong colours while loading.
(() => {
  const device = matchMedia('(prefers-color-scheme: dark)');
  let choice = 'auto';
  try {
    choice = localStorage.getItem('theme') ?? choice;
  } catch {
    // Storage can be blocked, in which case the choice lasts until the page closes
  }
  const apply = () => {
    const dark = choice === 'dark' || (choice !== 'light' && device.matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  };
  apply();
  device.addEventListener('change', apply);

  window.theme = {
    get: () => choice,
    set(next) {
      choice = next;
      apply();
      try {
        localStorage.setItem('theme', next);
      } catch {
        // As above
      }
    },
  };
})();
