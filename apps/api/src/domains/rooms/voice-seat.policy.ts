/** Who holds a voice seat: the account, and the browser or app installation it was taken from. */
export interface SeatHolder {
  accountUserId?: string | null | undefined;
  clientId?: string | undefined;
}

/**
 * Whether two seats of one room belong to one person, who then keeps only the
 * newer. Accounts compare by account, wherever they signed in. A guest is known
 * only by the browser, so a guest in another browser is another person.
 */
export function isSamePerson(left: SeatHolder, right: SeatHolder): boolean {
  if (left.accountUserId && right.accountUserId) return left.accountUserId === right.accountUserId;
  return Boolean(left.clientId) && left.clientId === right.clientId;
}
