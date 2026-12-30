/**
 * Which sections of the Prompts sidebar are folded.
 *
 * Only what differs from how a section starts is kept. The keys include repo
 * paths, and an entry a repo would be one left behind for every repo that ever
 * had a prompt in it.
 */

export type Folds = Readonly<Record<string, boolean>>;

/** A section, as far as its fold goes: its name, and how it starts out. */
export interface Foldable {
  key: string;
  folded: boolean;
}

export const isFolded = (folds: Folds, { key, folded }: Foldable): boolean => folds[key] ?? folded;

export function withFold(folds: Folds, section: Foldable, folded: boolean): Folds {
  const { [section.key]: _, ...rest } = folds;
  return folded === section.folded ? rest : { ...rest, [section.key]: folded };
}
