/** PostgreSQL counts since the last reset, so a lower value means it started again from zero. */
export const added = (now: number, before: number) => (now >= before ? now - before : now);
