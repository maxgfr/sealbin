/**
 * How far a deletion went. It is a request to each relay: one that did not take it keeps serving
 * the paste, so a deletion is called complete only when every relay accepted it.
 */
export interface Deletion {
  acceptedBy: readonly string[];
  /** How many relays were asked. */
  asked: number;
}

/** "2 of 5 relays" when some did not accept the deletion, null when all did. */
export function partOf({ acceptedBy, asked }: Deletion): string | null {
  return acceptedBy.length < asked ? `${acceptedBy.length} of ${asked} relays` : null;
}
