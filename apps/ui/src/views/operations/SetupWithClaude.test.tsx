import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vitest";
import { SETUP_PROMPT, SetupWithClaude } from "./SetupWithClaude";

const clipboard = vi.hoisted(() => ({ copyText: vi.fn<(text: string) => Promise<boolean>>(async () => true) }));

vi.mock("../../memory-clipboard", () => clipboard);

beforeEach(() => {
  clipboard.copyText.mockReset().mockResolvedValue(true);
});

test("the prompt is the one the Hub MCP expects", () => {
  expect(SETUP_PROMPT).toBe("Use the cchub MCP: call ops_setup_guide, then help me set up Operations for <describe your business>.");
});

test("starts closed and opens to explain what Claude does and show the prompt", async () => {
  const user = userEvent.setup();
  render(<SetupWithClaude />);
  const details = screen.getByText("Set up with Claude").closest("details") as HTMLDetailsElement;
  expect(details.open).toBe(false);
  await user.click(screen.getByText("Set up with Claude"));
  expect(details.open).toBe(true);
  expect(screen.getByText(/connected to the Hub MCP can do this setup for you/)).toBeTruthy();
  expect(screen.getByText(/leaves every new agent as a draft/)).toBeTruthy();
  expect(screen.getByLabelText("Setup prompt").textContent).toBe(SETUP_PROMPT);
});

test("Copy prompt copies the exact prompt and says Copied for a moment", async () => {
  const user = userEvent.setup();
  render(<SetupWithClaude />);
  await user.click(screen.getByText("Set up with Claude"));
  await user.click(screen.getByRole("button", { name: "Copy prompt" }));
  expect(clipboard.copyText).toHaveBeenCalledWith(SETUP_PROMPT);
  await waitFor(() => expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy());
  await waitFor(() => expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy(), { timeout: 3000 });
});

test("a copy the system refuses leaves the button as it was", async () => {
  const user = userEvent.setup();
  clipboard.copyText.mockResolvedValue(false);
  render(<SetupWithClaude />);
  await user.click(screen.getByText("Set up with Claude"));
  await user.click(screen.getByRole("button", { name: "Copy prompt" }));
  await waitFor(() => expect(clipboard.copyText).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button", { name: "Copy prompt" })).toBeTruthy();
});
