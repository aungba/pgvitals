import type { Autovacuum, Health, HealthTable, Pooler, TableSizes } from "../../src/app/lib/api";

const HOUR = 60 * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const table = (tableName: string, values: Partial<HealthTable> = {}): HealthTable => ({
  id: tableName, schemaName: "public", tableName, nLiveTup: 1_200_000, nDeadTup: 2000, deadTupRatio: 0.2,
  tableSizeBytes: 300 * 1024 ** 2, totalSizeBytes: 420 * 1024 ** 2,
  lastVacuum: null, lastAutovacuum: ago(9 * HOUR), lastAnalyze: null, lastAutoanalyze: ago(8 * HOUR),
  vacuumCount: 0, autovacuumCount: 41, seqScan: 310, idxScan: 8_120_000, cacheHitRatio: 99.4, idxCacheHitRatio: 99.9,
  estimatedBloatBytes: 12 * 1024 ** 2, estimatedBloatPct: 4, nHotUpd: 90_000, nUpd: 100_000, hotUpdateRatio: 90, ...values,
});

export const healthTables = () => ({
  capturedAt: ago(60_000),
  tables: [
    table("orders", { nDeadTup: 840_000, nLiveTup: 960_000, deadTupRatio: 46.7, lastAutovacuum: ago(50 * HOUR), hotUpdateRatio: 12, nHotUpd: 12_000 }),
    table("events", { schemaName: "audit", nLiveTup: 9_000_000, totalSizeBytes: 9 * 1024 ** 3, estimatedBloatBytes: 5 * 1024 ** 3, estimatedBloatPct: 61 }),
    table("customers"),
    // Never vacuumed, and nothing to vacuum
    table("countries", { nLiveTup: 249, nDeadTup: 0, deadTupRatio: 0, lastAutovacuum: null, totalSizeBytes: 65_536 }),
  ],
});

export function health(): Health {
  const history = Array.from({ length: 48 }, (_, i) => ({
    capturedAt: ago((48 - i) * HOUR / 2 - 25 * 60_000),
    cacheHitRatio: 98.9 + Math.sin(i / 6) / 4, walVelocityMbPerMin: 20 + (i % 9), archiveEnabled: true, archiveFailing: false,
    lastArchivedWal: "000000010000000A000000F1", lastFailedWal: null, dbSizeBytes: (40 + i / 50) * 1024 ** 3, numBackends: 30 + (i % 5),
    xidAge: 180_000_000, autovacuumFreezeMaxAge: 200_000_000, xidPercentUsed: 8.38,
  }));
  return {
    current: history[47],
    history,
    day: {
      commits: 4_100_000, rollbacks: 310, deadlocks: 2, conflicts: 0, tempFileBytes: 3 * 1024 ** 3, checkpointsRequested: 3, checkpointsTimed: 288,
      checkpointWriteMs: 900_000, checkpointSyncMs: 4000, archivedWal: 1800, failedWal: 0,
    },
  };
}

export const autovacuum = (): Autovacuum => ({
  enabled: true,
  maxWorkers: 3,
  running: [{ task: "VACUUM ANALYZE audit.events", seconds: 754 }],
  waiting: [{ schemaName: "public", tableName: "orders", deadTuples: 840_000, deadTupleRatio: 46.7, startsAt: 192_050, disabled: false, lastVacuum: ago(50 * HOUR) }],
});

export const tableXids = () => ({
  freezeMaxAge: 200_000_000,
  tables: [{ schemaName: "audit", tableName: "events", xidAge: 180_000_000, xidPercent: 8.38, tableSize: 9 * 1024 ** 3, lastVacuum: ago(9 * HOUR) }],
});

export const tableSizes = (): TableSizes => ({
  capturedAt: ago(20 * 60_000),
  tables: healthTables().tables.map((t, i) => ({
    schemaName: t.schemaName, tableName: t.tableName, tableSizeBytes: t.tableSizeBytes, indexSizeBytes: 120 * 1024 ** 2,
    totalSizeBytes: t.totalSizeBytes, growthRateBytesPerDay: [14 * 1024 ** 2, 210 * 1024 ** 2, -3 * 1024 ** 2, null][i],
  })),
  history: healthTables().tables.flatMap((t) =>
    Array.from({ length: 10 }, (_, day) => ({
      schemaName: t.schemaName, tableName: t.tableName, totalSizeBytes: t.totalSizeBytes * (0.9 + day / 100), capturedAt: ago((10 - day) * 24 * HOUR),
    }))
  ),
});

const slot = { plugin: null, slotType: "physical", walStatus: "reserved", restartLsn: "A/F1000000", confirmedFlushLsn: null, temporary: false, conflicting: false };
export const slots = () => ({
  capturedAt: ago(60_000), error: null,
  slots: [
    { ...slot, id: "s1", slotName: "old_warehouse", active: false, retainedBytes: 640 * 1024 ** 2, slotType: "logical", plugin: "pgoutput" },
    { ...slot, id: "s2", slotName: "replica_1", active: true, retainedBytes: 1024 },
  ],
});
export const replicas = () => ({
  capturedAt: ago(60_000), error: null,
  replicas: [
    { id: "r1", replicaName: "replica_1", clientAddr: "10.0.2.14", replicationState: "streaming", byteLag: 81_920, timeLagSeconds: 0.4, writeLagMs: 0.9, flushLagMs: 2.1, replayLagMs: 400 },
    { id: "r2", replicaName: "reporting", clientAddr: "10.0.2.15", replicationState: "streaming", byteLag: 88 * 1024 ** 2, timeLagSeconds: 64, writeLagMs: 1.2, flushLagMs: 3, replayLagMs: 64_000 },
  ],
});
export const replicaHistory = () => ({
  history: Array.from({ length: 96 }, (_, i) => i).flatMap((i) => [
    { capturedAt: ago((96 - i) * HOUR / 4), replicaName: "replica_1", byteLag: 1000, timeLagSeconds: 0.4 },
    { capturedAt: ago((96 - i) * HOUR / 4), replicaName: "reporting", byteLag: 1000, timeLagSeconds: i > 70 ? 64 : 3 },
  ]),
});

export const pooler = (): Pooler => ({
  configured: true, access: "edit", checkedAt: ago(2 * 60_000), error: null,
  pools: [
    { poolName: "shop", userName: "web", clActive: 20, clWaiting: 7, svActive: 20, svIdle: 0, maxWaitMs: 4200 },
    { poolName: "shop", userName: "worker", clActive: 3, clWaiting: 0, svActive: 3, svIdle: 2, maxWaitMs: 0 },
  ],
});
export const poolerHistory = () => ({
  history: Array.from({ length: 288 }, (_, i) => ({ at: ago((288 - i) * 5 * 60_000), clActive: 20 + (i % 4), clWaiting: i > 260 ? 7 : i % 60 === 0 ? 2 : 0, maxWaitMs: 100 })),
});
