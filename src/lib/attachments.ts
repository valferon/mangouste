/**
 * Images on their way into a message.
 *
 * Reading one takes a noticeable part of a second and a drop reads them one at
 * a time, so there is a window where the composer shows some of what was
 * dropped and Enter would send only that. The composer counts what it is still
 * reading and holds the message until the count is back to zero.
 */

/** Count `work` as in progress for as long as it runs, however it ends. */
export async function holding<T>(
  count: (delta: 1 | -1) => void,
  work: () => Promise<T>,
): Promise<T> {
  count(1);
  try {
    return await work();
  } finally {
    count(-1);
  }
}

/**
 * What sending the composer does right now.
 *
 * `wait`: there is something to send, but part of it is still being read.
 */
export function composerSend(composer: {
  alive: boolean;
  text: string;
  /** Images ready to go. An image with no caption is still a message. */
  attachments: number;
  /** Drops and pastes still being read. */
  reading: number;
}): "nothing" | "wait" | "send" {
  if (!composer.alive) return "nothing";
  if (composer.reading > 0) return "wait";
  return composer.text.trim() !== "" || composer.attachments > 0 ? "send" : "nothing";
}

/**
 * The strip once `sent` has gone: whatever landed during the send stays.
 *
 * By id and not by "the list is unchanged". One late image made that false, and
 * the images just sent stayed in the composer to be sent again.
 */
export function removeSent<T extends { id: string }>(current: T[], sent: readonly T[]): T[] {
  if (sent.length === 0) return current;
  const gone = new Set(sent.map((image) => image.id));
  return current.filter((image) => !gone.has(image.id));
}
