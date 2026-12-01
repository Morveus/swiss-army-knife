/* Evaluates the regular expression off the main thread: an expression with
   catastrophic backtracking blocks this worker, which the UI can kill, rather
   than freezing the tab. */

self.onmessage = (e) => {
  const { pattern, flags, text, replace, doReplace } = e.data || {};
  try {
    const re = new RegExp(pattern, flags.includes('g') ? flags : flags + 'g');
    const matches = [];
    let m, guard = 0;
    while ((m = re.exec(text)) !== null) {
      matches.push({ index: m.index, text: m[0], groups: m.slice(1), named: m.groups ? { ...m.groups } : null });
      if (m[0] === '') re.lastIndex++;               // empty match: step forward so we do not loop
      if (++guard >= 5000) break;
      if (matches.length >= 5000) break;
    }
    const replaced = doReplace ? text.replace(re, replace) : null;
    self.postMessage({ ok: true, matches, replaced, truncated: guard >= 5000 });
  } catch (err) {
    self.postMessage({ ok: false, error: err.message });
  }
};
