import { useQuery } from "@tanstack/react-query";
import { getDatabases } from "./api";
import { useApiToken } from "./useApiToken";

/** Whether the list of databases came, without this one. The switcher in the menu loads the same list. */
export function useDatabaseMissing(dbId: string | undefined): boolean {
  const { isReady } = useApiToken();
  const { data } = useQuery({ queryKey: ["database-switcher", dbId], queryFn: () => getDatabases(), enabled: isReady && !!dbId });
  return !!dbId && !!data && !data.some((d) => d.id === dbId);
}
