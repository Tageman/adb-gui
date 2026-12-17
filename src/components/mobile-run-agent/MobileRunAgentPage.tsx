import { useEffect } from "react";
import { LocalAgentPage } from "@/components/agent-conversation/LocalAgentPage";
import { useT } from "@/i18n";
import { startMobileRunRuntime, useMobileRunStore } from "@/store/mobileRunAgent";

export function MobileRunAgentPage({ active }: { active: boolean }) {
  const labels = useT().mobileRunAgent;
  const state = useMobileRunStore();
  useEffect(startMobileRunRuntime, []);
  return <LocalAgentPage active={active} section="mobilerunagent" labels={labels} state={state} />;
}
