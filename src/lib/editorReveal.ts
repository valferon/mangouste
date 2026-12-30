/**
 * The jump still wanted once an editor has acted on the one numbered `nonce`.
 *
 * App holds the last jump and hands it to any editor on that file, and an
 * editor's own memory of having served it dies with its tab. Left in place, a
 * file closed and opened again from the tree went back to the old search match
 * with its preview off. Compared by number, so a second jump made while the
 * first was landing is not thrown away with it.
 */
export function consumeReveal<T extends { nonce: number }>(current: T | null, nonce: number): T | null {
  return current?.nonce === nonce ? null : current;
}
