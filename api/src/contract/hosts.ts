// A host's name, compared one way everywhere (docs/specs/peer-dialogue.md
// 「一個主機名稱」). What is stored keeps the form it was written in: the
// dialogue archive and the recaps name the full `os.hostname()`
// (`quasar.local`, `jen-MINIPC-PN53`), the lineage and the ledger its first
// part; two names are the same host when their ids are equal. Pure.

/** The name's first part (before the first dot), as the lineage and the ledger write it. */
export function shortHostName(name: string): string {
  const trimmed = name.trim();
  return trimmed.split('.')[0]?.trim() || trimmed;
}

/** What two host names are compared by: the first part, lower case. */
export function hostId(name: string): string {
  return shortHostName(name).toLowerCase();
}

/** Whether two names are the same host. */
export function sameHost(a: string, b: string): boolean {
  return hostId(a) === hostId(b);
}
