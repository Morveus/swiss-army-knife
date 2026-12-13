/* Original palettes and silhouettes for the simulated screen.
   Each palette lists paper, surface, ink, muted ink, line, accent,
   incoming bubble, outgoing bubble and outgoing ink. */
const palettes = {
  porcelain: [
    ['#f9f7f3', '#fffdfa', '#1d293b', '#586779', '#e3e1df', '#385ac5', '#ebe9e5', '#395aca', '#fff'],
    ['#191d2b', '#222839', '#f4f4ff', '#adb8ce', '#343d54', '#adc0ff', '#31394c', '#9cb2ff', '#172344'],
  ],
  material: [
    ['#f6f1ff', '#efe7fc', '#292238', '#625772', '#dfd6ed', '#684d94', '#fffaff', '#dfd0fa', '#292039'],
    ['#211c2c', '#2d263c', '#f4eaff', '#c4b4d7', '#42364e', '#d2b7ff', '#362d45', '#d2b7ff', '#322048'],
  ],
  grove: [
    ['#f3efe0', '#fbf8ef', '#27342a', '#546556', '#e0dbc9', '#35634b', '#fdfbf4', '#d5e8cb', '#1f3926'],
    ['#222d29', '#283930', '#ecf6e8', '#b5c8b7', '#3b5046', '#a8d7a8', '#34473f', '#bad8a9', '#223a29'],
  ],
  fern: [
    ['#eaf2ee', '#dcece3', '#143a37', '#476762', '#c5dcd3', '#1a6a63', '#f9fffa', '#246b63', '#fff'],
    ['#142c2b', '#193736', '#ebf8f2', '#a5c8be', '#2d4d47', '#92ddd0', '#254442', '#85d0c0', '#143b37'],
  ],
  indigo: [
    ['#f6f8ff', '#ecf0fc', '#24294e', '#596486', '#d5dced', '#4d509e', '#e8ecfa', '#4d509e', '#fff'],
    ['#1a1e35', '#242946', '#eef1ff', '#b6bfeb', '#3a4163', '#c0c6ff', '#303653', '#afbcff', '#262849'],
  ],
  prism: [
    ['#fefaff', '#fff', '#32203f', '#6f557b', '#eccfef', '#813c91', '#f4e6f4', '#a23881', '#fff'],
    ['#29192d', '#35223c', '#ffeefe', '#d0afcf', '#553359', '#f4a8e7', '#492c50', '#a13b8a', '#fff'],
  ],
  lagoon: [
    ['#eaf5fe', '#f6faff', '#1c364b', '#42657c', '#c8e0ef', '#276b8f', '#fff', '#c4e6f3', '#183a50'],
    ['#162936', '#1c3548', '#eaf7ff', '#a8c9df', '#315065', '#95d6f7', '#284557', '#a4dbef', '#17374a'],
  ],
  quartz: [
    ['#f7f3ed', '#f0e9dd', '#392820', '#715a4b', '#e4d8c6', '#855130', '#fff9f0', '#955535', '#fff'],
    ['#282019', '#35291f', '#fff1e0', '#d1b59c', '#523b2e', '#ffba87', '#443328', '#f0b185', '#46291c'],
  ],
  bloom: [
    ['#fef6f6', '#fffafa', '#3f202d', '#785460', '#f1d5df', '#a1395d', '#f5e1e9', '#902e64', '#fff'],
    ['#301d29', '#3c2534', '#ffeff5', '#deb3c7', '#593949', '#f6a0c6', '#4c2b3f', '#a43b72', '#fff'],
  ],
};

const styles = {
  porcelain: { radius: 19, header: 'split', wallpaper: 'plain', outlined: true, font: 'apple' },
  material: { radius: 24, header: 'side', wallpaper: 'orb', pill: true, font: 'android' },
  grove: { radius: 11, header: 'split', wallpaper: 'seeds', outlined: true, font: 'apple' },
  fern: { radius: 6, header: 'side', wallpaper: 'seeds', tintedHeader: true, font: 'android' },
  indigo: { radius: 15, header: 'side', wallpaper: 'grid', outlined: true, font: 'system' },
  prism: { radius: 21, header: 'split', wallpaper: 'wash', gradient: '#593aa0', font: 'system' },
  lagoon: { radius: 13, header: 'side', wallpaper: 'waves', tintedHeader: true, font: 'system' },
  quartz: { radius: 8, header: 'split', wallpaper: 'grid', font: 'android' },
  bloom: { radius: 19, header: 'side', wallpaper: 'wash', gradient: '#613183', outlined: true, font: 'system' },
};

export function conversationTheme(id, mode) {
  const [paper, surface, ink, muted, line, accent, incoming, outgoing, sentInk] = palettes[id][mode === 'dark' ? 1 : 0];
  return { paper, surface, ink, muted, line, accent, incoming, outgoing, sentInk, ...styles[id] };
}
