const DISPLAY_NAMES = [
  { match: /^phi3/i, label: 'BnexusAI-5.0-beta' },
  { match: /^gemma/i, label: 'BnexusAI-5.6-beta4' }
];

// Gemini ids are shown raw by the catalogue, which reads poorly in a picker
// ("gemini-3.8-flash" next to "BnexusAI-5.6-beta4"). The id sent to the server
// is unchanged; only the label is prettier.
const GEMINI_LATEST = [
  { match: /^gemini-flash-lite-latest$/i, label: 'Gemini Flash Lite (latest)' },
  { match: /^gemini-flash-latest$/i, label: 'Gemini Flash (latest)' },
  { match: /^gemini-pro-latest$/i, label: 'Gemini Pro (latest)' }
];
const GEMINI_VERSIONED = /^gemini-(\d+(?:\.\d+)?)-(flash|pro)(-lite)?$/i;

export function displayModelName(tag) {
  const t = String(tag || '');
  for (const d of DISPLAY_NAMES) {
    if (d.match.test(t)) return d.label;
  }
  for (const d of GEMINI_LATEST) {
    if (d.match.test(t)) return d.label;
  }
  const gemini = t.match(GEMINI_VERSIONED);
  if (gemini) {
    const tier = gemini[2][0].toUpperCase() + gemini[2].slice(1).toLowerCase();
    return `Gemini ${gemini[1]} ${tier}${gemini[3] ? ' Lite' : ''}`;
  }
  return t;
}
