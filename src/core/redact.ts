/** Regex-level PII minimisation before text reaches Claude. Production would add NER. */
const RULES: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[EMAIL]"],
  [/\b\d{16}\b/g, "[NOMOR_ID]"],
  [/(?:\+?62|\b0)8\d{1,3}[\s-]?\d{3,4}[\s-]?\d{3,5}\b/g, "[TELEPON]"],
];

export function redact(text: string): string {
  return RULES.reduce((t, [re, token]) => t.replace(re, token), text);
}
