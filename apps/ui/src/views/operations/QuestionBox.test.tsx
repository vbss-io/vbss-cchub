import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { QuestionBox } from "./QuestionBox";

const setup = (onAsk: (question: string) => Promise<unknown> = vi.fn(async () => undefined)) => {
  render(<QuestionBox label="Question" placeholder="Ask" submitLabel="Send" failure="Could not send." success="Sent." onAsk={onAsk} />);
  return { onAsk, send: () => screen.getByRole("button", { name: "Send" }) as HTMLButtonElement, box: () => screen.getByLabelText("Question") };
};

test("a question of exactly 1000 characters is sent", async () => {
  const user = userEvent.setup();
  const { onAsk, send, box } = setup();
  await user.click(box());
  await user.paste("x".repeat(1000));
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(send());
  await waitFor(() => expect(onAsk).toHaveBeenCalledWith("x".repeat(1000)));
});

test("a question over 1000 characters is refused with a friendly message and cannot be sent", async () => {
  const user = userEvent.setup();
  const { onAsk, send, box } = setup();
  await user.click(box());
  await user.paste("x".repeat(1001));
  expect(screen.getByRole("alert").textContent).toBe("The question can have up to 1000 characters. It has 1001.");
  expect(send().disabled).toBe(true);
  await user.click(send());
  expect(onAsk).not.toHaveBeenCalled();
});

test("trailing spaces do not count toward the limit", async () => {
  const user = userEvent.setup();
  const { send, box } = setup();
  await user.click(box());
  await user.paste(`${"x".repeat(1000)}    `);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(send().disabled).toBe(false);
});
