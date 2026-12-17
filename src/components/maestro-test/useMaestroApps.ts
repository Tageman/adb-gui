import { useEffect, useState } from "react";
import { fallbackAppInfo } from "@/lib/appInfo";
import { loadAppInfoSources } from "@/lib/appInfoLoader";
import { getInstalledApps, listPackages, readAppInfoCache, type AppInfo } from "@/lib/tauri";

type Inventory = { key: string; apps: AppInfo[]; state: "loading" | "ready" | "error" };

export function useMaestroApps(serial: string | null, cacheKey: string, revision: number) {
  const key = serial ? `${serial}:${revision}` : "";
  const [inventory, setInventory] = useState<Inventory>({ key: "", apps: [], state: "loading" });

  useEffect(() => {
    if (!serial) return;
    let active = true;
    void loadAppInfoSources({
      readCache: () => readAppInfoCache(cacheKey),
      readFresh: () => getInstalledApps(serial).catch(async () => (await listPackages(serial)).map(fallbackAppInfo)),
      isCurrent: () => active,
      onCacheRead: () => {},
      onOptimisticCache: apps => setInventory({ key, apps, state: "loading" }),
      onFresh: apps => setInventory({ key, apps, state: "ready" }),
    }).then(result => {
      if (!active) return;
      if (result.status === "failed") setInventory({ key, apps: result.cached, state: "error" });
      if (result.status === "fresh") {
        const cached = new Map(result.cached.map(app => [app.packageName, app]));
        const apps = result.fresh.map(app => {
          const prior = cached.get(app.packageName);
          return prior?.lastUpdateTime === app.lastUpdateTime && prior.icon && !app.icon
            ? { ...app, icon: prior.icon } : app;
        });
        setInventory({ key, apps, state: "ready" });
      }
    });
    return () => { active = false; };
  }, [serial, cacheKey, key]);

  return inventory.key === key && serial ? inventory : { key, apps: [], state: "loading" as const };
}
