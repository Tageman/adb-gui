import { describe, expect, it } from "vitest";
import { maestroTestZh } from "@/i18n/messages/maestro-test-zh-CN";
import { describeCommand, describeProgress, failureExplanation } from "./progress";

describe("Maestro readable progress", () => {
  it("explains invalid tab operations instead of presenting them as a timeout", () => {
    expect(failureExplanation("ENVIRONMENT",maestroTestZh,"Error: switch_tab missing · WEB_TAB_NOT_FOUND")).toBe(maestroTestZh.webMissingTab);
    expect(failureExplanation("ENVIRONMENT",maestroTestZh,"Error: close_tab · WEB_LAST_TAB")).toBe(maestroTestZh.webLastTab);
  });
  it("never presents entered credentials as progress", () => {
    expect(describeCommand('Input text "test-password"', maestroTestZh)).toBe("输入文字");
  });
  it("keeps actual command targets without inventing source step numbers", () => {
    expect(describeProgress({sequence:1, state:null, message:"raw",type:"execution.command",data:{command_label:'Tap on "新建"',command_ordinal:4}},maestroTestZh)).toBe('点击 "新建"');
    expect(failureExplanation("UNKNOWN",maestroTestZh)).toBe(maestroTestZh.unknownFailure);
  });
});
