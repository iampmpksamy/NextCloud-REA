/**
 * What is wrong with a number that was typed, or null. An empty field and "5e" look the same to the page,
 * and empty often means "no limit". So this has to be asked before anything is saved.
 */
export function wrongNumber(): string | null {
  const root = document.querySelector('dialog[open]') ?? document;
  const bad = [...root.querySelectorAll<HTMLInputElement>('input[type=number]')].find((i) => !i.validity.valid);
  if (!bad) return null;
  bad.focus();
  const range = bad.max ? ` from ${bad.min} to ${bad.max}` : '';
  return `“${bad.labels?.[0]?.textContent?.trim() ?? 'This field'}” needs a ${bad.step === 'any' ? '' : 'whole '}number${range}${bad.required ? '' : ', or nothing for no limit'}.`;
}
