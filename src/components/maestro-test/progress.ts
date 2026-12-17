import type { RunEvent } from "@/lib/maestroTest";
import type { maestroTestEn } from "@/i18n/messages/maestro-test-en";

export function describeCommand(command: string, labels: typeof maestroTestEn) {
  const actions: Record<string,string> = {tap_on:labels.commandNames.tap,input_text:labels.commandNames.input,assert_visible:labels.commandNames.assert,assert_not_visible:labels.commandNames.assert,launch_app:labels.commandNames.launch,back:labels.commandNames.back,hide_keyboard:labels.commandNames.hide,swipe:labels.commandNames.swipe,scroll_until_visible:labels.commandNames.scroll,wait_for_animation:labels.commandNames.wait};
  if(actions[command]) return actions[command];
  const web = (Object.keys(labels.webActions) as (keyof typeof labels.webActions)[]).find(action=>command.startsWith(action+" "));
  if(web)return `${labels.webActions[web]} ${command.slice(web.length+1)}`;
  const replacements: [string, string][] = [
    ["click ", labels.commandNames.tap], ["assert_visible ", labels.commandNames.assert], ["assert_not_visible ", labels.commandNames.assert], ["assert_url ", labels.commandNames.assert], ["wait ", labels.commandNames.wait], ["goto ", labels.commandNames.launch],
    ["Tap on ", labels.commandNames.tap], ["Input text", labels.commandNames.input],
    ["Assert that ", labels.commandNames.assert], ["Wait for animations", labels.commandNames.wait],
    ["Launch app ", labels.commandNames.launch], ["Press back", labels.commandNames.back],
    ["Hide keyboard", labels.commandNames.hide], ["Swipe ", labels.commandNames.swipe],
    ["Scroll until ", labels.commandNames.scroll],
  ];
  const replacement = replacements.find(([prefix]) => command.startsWith(prefix));
  if (!replacement) return command;
  if (command.startsWith("Input text")) return replacement[1];
  return `${replacement[1]} ${command.slice(replacement[0].length)}`.trim();
}

export function describeProgress(event: RunEvent, labels: typeof maestroTestEn) {
  const data = event.data;
  if (event.type === "execution.command" && data?.command_label) return describeCommand(data.command_label, labels);
  if (event.type === "execution.started") return labels.engineStarting;
  if (event.type === "execution.finished") return data?.succeeded ? labels.flowDone : labels.flowFailed;
  return event.message;
}

export function failureExplanation(type: string | null, labels: typeof maestroTestEn, reason?: string|null) {
  if(reason?.endsWith(" · WEB_TAB_NOT_FOUND"))return labels.webMissingTab;
  if(reason?.endsWith(" · WEB_LAST_TAB"))return labels.webLastTab;
  if(reason?.endsWith(" · WEB_TAB_EXISTS"))return labels.webDuplicateTab;
  const explanations: Record<string, string> = {
    LOCATOR: labels.failureLocator, ASSERTION: labels.failureAssertion,
    ENVIRONMENT: labels.failureEnvironment, TIMEOUT: labels.failureTimeout,
    FIXTURE: labels.failureFixture, YAML_SYNTAX: labels.failureSyntax,
  };
  return explanations[type ?? ""] ?? labels.unknownFailure;
}
