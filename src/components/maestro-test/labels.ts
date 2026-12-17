import { useLocaleStore } from "@/store/locale";

import { maestroTestEn } from "@/i18n/messages/maestro-test-en";
import { maestroTestZh, maestroTestStatesZh } from "@/i18n/messages/maestro-test-zh-CN";

export function useMaestroLabels() {
  return useLocaleStore((state) => state.locale) === "zh-CN" ? maestroTestZh : maestroTestEn;
}

export const maestroStateLabel = (state: string, chinese: boolean) =>
  chinese ? (maestroTestStatesZh[state] ?? state) : state.toLowerCase().replace(/_/g, " ");
