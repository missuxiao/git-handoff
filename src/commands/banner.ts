// Five rows of half-block lettering. Each letter uses 8 cells, or 5 in a split pane.
const wide = [
  ['██    ██', ' ▄████▄ ', '██▄   ██', '██████▄ ', ' ▄████▄ ', '████████', '████████'],
  ['██    ██', '██    ██', '████▄ ██', '██    ██', '██    ██', '██      ', '██      '],
  ['████████', '████████', '██ ▀████', '██    ██', '██    ██', '██████  ', '██████  '],
  ['██    ██', '██    ██', '██   ▀██', '██    ██', '██    ██', '██      ', '██      '],
  ['██    ██', '██    ██', '██    ██', '██████▀ ', ' ▀████▀ ', '██      ', '██      '],
];
const medium = [
  ['█   █', '▄███▄', '█▄  █', '████▄', '▄███▄', '█████', '█████'],
  ['█   █', '█   █', '██▄ █', '█   █', '█   █', '█    ', '█    '],
  ['█████', '█████', '█ █ █', '█   █', '█   █', '████ ', '████ '],
  ['█   █', '█   █', '█ ▀██', '█   █', '█   █', '█    ', '█    '],
  ['█   █', '█   █', '█  ▀█', '████▀', '▀███▀', '█    ', '█    '],
];

/** A self-contained terminal mark. Reserve the last column to avoid auto-wrap. */
export function renderBanner(columns: number, color: boolean): string {
  const ink = (rgb: string, text: string) => color ? `\x1b[38;2;${rgb}m${text}\x1b[0m` : text;
  const line = (text: string) => ink('80;139;164', text);
  const node = ink('255;191;112', '◆');
  const title = 'Git Handoff';
  if (columns < 50) {
    if (columns < 12) return 'HANDOFF'.slice(0, Math.max(0, columns - 1));
    return columns < 20 ? title : `${line('●───')}${node}  ${title}`;
  }

  const rows = columns >= 75 ? wide : medium;
  const gap = rows === wide ? '  ' : ' ';
  const pad = rows === wide ? '  ' : '   ';
  const inside = rows[0].join(gap).length + pad.length * 2;
  const rail = line('│');
  const tones = ['74;180;255', '69;194;249', '66;207;239', '68;219;224', '78;229;206', '99;237;187', '133;242;170'];
  return [
    line('╭── ') + title + line(' ' + '─'.repeat(inside - title.length - 18) + '○──┬────────') + node + line('─╮'),
    rail + ' '.repeat(inside - 11) + line('╰────●     │'),
    ...rows.map(row => rail + pad + row.map((letter, i) => ink(tones[i], letter)).join(gap) + pad + rail),
    rail + ' '.repeat(inside) + rail,
    line('╰' + '─'.repeat(inside) + '╯'),
  ].join('\n');
}
