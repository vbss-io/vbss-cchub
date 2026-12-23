const AT = "@";
const STAND_IN = "\uFF20";
const COMMAND_START = /^\s*[/!#]/;

export function sealInput(text: string): string {
  const sealed = text.replaceAll(AT, STAND_IN);
  return COMMAND_START.test(sealed) ? `Text:\n${sealed}` : sealed;
}

export const openOutput = (text: string): string => text.replaceAll(STAND_IN, AT);
