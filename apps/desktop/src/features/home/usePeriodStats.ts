import {
  type PeriodStats,
  type StatsPeriod,
  isStatsPeriod,
  periodBoundaries,
  periodStats,
  startOfDay,
} from "@voltip/shared";
import { useBackend, useUiState } from "@voltip/ui";
import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY = "voltip.home.stats";
const HOUR_MS = 3_600_000;

function storedPeriod(): StatsPeriod {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return isStatsPeriod(stored) ? stored : "all";
  } catch (_error) {
    return "all";
  }
}

/** The span the statistics cover: the whole history until the user picks another, then the last
 *  one picked, the next time the app starts too. */
export function useStatsPeriod(): [StatsPeriod, (period: StatsPeriod) => void] {
  const [period, setPeriod] = useState(storedPeriod);
  const choose = useCallback((next: StatsPeriod) => {
    setPeriod(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch (_error) {
      // Nowhere to keep it: the choice lasts as long as the window.
    }
  }, []);
  return [period, choose];
}

/** The numbers of `period`, asked of the core again as a take is added or removed, the history is
 *  cleared, and the day (the hour, for today) turns. The last answer stays until the next one
 *  comes; `undefined` before the first. */
export function usePeriodStats(period: StatsPeriod, now: number): PeriodStats | undefined {
  const { backend } = useBackend();
  const { history_total: total, history_recent: recent } = useUiState();
  const newest = recent[0]?.id;
  const [stats, setStats] = useState<PeriodStats | undefined>(undefined);
  const step = period === "today" ? now - (now % HOUR_MS) : startOfDay(now);
  useEffect(() => {
    let live = true;
    const boundaries = periodBoundaries(period, step);
    backend.historyStats(boundaries).then(
      (answer) => {
        if (live) setStats(periodStats(period, answer, boundaries));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
    // `total` and `newest` say that the history changed.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [backend, period, step, total, newest]);
  return stats;
}
