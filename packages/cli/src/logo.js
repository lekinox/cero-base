// the blocks between brackets are drawn the other way around, to round the letters
const ART = [
  '   ▄▆▇▇▆▄   ▄▆▇▇▆▄   ▄▆▇▇▆▄   ▄▆▇▇▆▄',
  '  ▟█▛  [▏]█▌ ▟█▛  [▏]█▌ ▟█▛  [▏]█▌ ▟█▛  [▏]█▌',
  ' ▟█▛  ▝[▃▃] ▟█[▃▃▃▃▃▃] ▟█▛  ▝[▃▃] ▟█▛  ▟█▛',
  '[▋]██▁▁▟█▛ [▋]██▁▁▟█▛ ▟█▛      [▋]██▁▁▟█▛',
  ' [▅▃▂▂▃▅]   [▅▃▂▂▃▅] [▂▂▃]        [▅▃▂▂▃▅]'
]

export const LOGO = ART.map((line) => {
  const drawn = line.replaceAll('[', '\x1b[7m').replaceAll(']', '\x1b[27m')
  return `  \x1b[38;5;81m${drawn}\x1b[0m`
}).join('\n')
