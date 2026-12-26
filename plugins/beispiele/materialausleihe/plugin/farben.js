/** Übernimmt Farben und Sprache des Vereins, auch wenn sie sich ändern. Im CSS heißen die Farben --bg, --text, --primary … */
export async function useTheme(bridge) {
  const apply = ({ theme, locale }) => {
    const root = document.documentElement;
    for (const [name, value] of Object.entries(theme.colors)) root.style.setProperty(`--${name}`, value);
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    root.lang = locale;
  };
  bridge.on('context.changed', apply);
  const context = await bridge.call('context.get', {});
  apply(context);
  return context;
}
