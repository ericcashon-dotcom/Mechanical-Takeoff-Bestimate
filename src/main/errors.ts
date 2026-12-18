/**
 * The two ways a call from the page ends without a value on purpose. Anything else that a
 * handler throws is an unexpected failure and is logged with its stack.
 */

/** The call broke a rule of section 12: a wrong argument, or a handle or token main did not issue. */
export class Refused extends Error {
  override readonly name = 'Refused';
}

/** The Platform member exists in the contract but is built in a later stage. */
export class NotImplementedInThisStage extends Error {
  override readonly name = 'NotImplementedInThisStage';
  constructor(readonly member: string) {
    super(`${member} is not implemented in this stage`);
  }
}

/** The errno code of a file-system error, or null. */
export function errnoCode(err: unknown): string | null {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' ? code : null;
}
