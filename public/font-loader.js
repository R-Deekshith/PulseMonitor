const fontStylesheet = document.querySelector('link[data-async-fonts]');

if (fontStylesheet) {
  const enableFonts = () => {
    fontStylesheet.media = 'all';
  };

  const loaded = performance.getEntriesByName(fontStylesheet.href).some((entry) => entry.responseEnd > 0);
  if (loaded) {
    enableFonts();
  } else {
    fontStylesheet.addEventListener('load', enableFonts, { once: true });
  }
}
