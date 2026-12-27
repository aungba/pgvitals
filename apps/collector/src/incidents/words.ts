/* Words shared by the causes: numbers, names and SQL that is safe to copy */

export const plural = (n: number, one: string, many = `${one}s`) => `${Math.round(n).toLocaleString("en-US")} ${Math.round(n) === 1 ? one : many}`;
export const num = (n: number) => (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString("en-US");
export const ms = (n: number) => (n >= 1000 ? `${num(n / 1000)} s` : `${num(n)} ms`);
export const duration = (seconds: number) =>
  seconds < 90 ? plural(seconds, "second") : seconds < 90 * 60 ? plural(seconds / 60, "minute") : plural(seconds / 3600, "hour");
export const bytes = (n: number) => {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${num(n)} ${units[i]}`;
};
export const service = (app: string | null) => app ?? "A service without a name";
/** One line, short enough to read. */
export const shortSql = (sql: string, length = 90) => {
  const line = sql.replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length).trimEnd()}…` : line;
};
export const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
export const ident = (name: string) => (/^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`);
