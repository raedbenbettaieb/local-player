/* Parses .srt and .vtt text into [{ start, end, text }] sorted by start time. */
function parseSubtitles(source) {
  const stamp = '(?:(\\d+):)?(\\d{1,2}):(\\d{1,2})[.,](\\d{1,3})';
  const timing = new RegExp(`${stamp}\\s*-->\\s*${stamp}`);
  const seconds = (h, m, s, ms) => Number(h || 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
  const cues = [];
  const blocks = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => timing.test(l));
    if (at < 0) continue;
    const m = timing.exec(lines[at]);
    const text = lines.slice(at + 1).join('\n')
      .replace(/<[^>]*>|\{\\[^}]*\}/g, '')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      .trim();
    if (text) cues.push({ start: seconds(m[1], m[2], m[3], m[4]), end: seconds(m[5], m[6], m[7], m[8]), text });
  }
  return cues.sort((a, b) => a.start - b.start);
}
