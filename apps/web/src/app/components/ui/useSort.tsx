"use client";

import { useState } from "react";
import { SortHeader } from "./Table";

type Value = string | number | null;

/** Sorts the rows of a table by the column whose header was clicked. Empty values stay last. */
export function useSort<T, K extends string>(columns: Record<K, (row: T) => Value>, start: K) {
  const [sort, setSort] = useState<{ key: K; descending: boolean }>({ key: start, descending: true });

  return {
    sorted: (rows: T[]) =>
      [...rows].sort((a, b) => {
        const [x, y] = [columns[sort.key](a), columns[sort.key](b)];
        if (x === null || y === null) return Number(x === null) - Number(y === null);
        return (sort.descending ? -1 : 1) * (typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y));
      }),
    /** `text` columns start at A, the others at the highest value. */
    header: (key: K, label: string, kind: "num" | "text" | "time" = "num") => (
      <SortHeader
        num={kind === "num"}
        sorted={sort.key === key ? (sort.descending ? "descending" : "ascending") : null}
        onSort={() => setSort({ key, descending: sort.key === key ? !sort.descending : kind !== "text" })}
      >
        {label}
      </SortHeader>
    ),
  };
}
