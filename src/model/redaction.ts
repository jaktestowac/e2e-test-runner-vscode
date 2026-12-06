// Path redaction shared by Copy Diagnostics and output.log (VSF-024). Workspace folders become
// <workspaceN> and the home folder `~`, in both slash styles, in JSON-escaped form (doubled
// backslashes) and regardless of letter case (a drive letter may be E: in one place and e: in another).

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function redactPath(text: string, home: string, workspaceFolders: readonly string[]): string {
  let out = text;
  const replace = (from: string, to: string): void => {
    if (!from) return;
    const back = from.replaceAll('/', '\\');
    // The doubled form first: it contains the single-backslash form.
    for (const variant of new Set([back.replaceAll('\\', '\\\\'), from, from.replaceAll('\\', '/'), back])) out = out.replace(new RegExp(escapeRegExp(variant), 'gi'), () => to);
  };
  for (const [i, f] of [...workspaceFolders].sort((a, b) => b.length - a.length).entries()) replace(f, `<workspace${i}>`);
  replace(home, '~');
  return out;
}
