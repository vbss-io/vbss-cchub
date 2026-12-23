import { answerBlocks } from "../../meetings-model";

export function CardAnswer({ answer }: { answer: string }) {
  return (
    <div className="meet__answer">
      {answerBlocks(answer).map((block, index) =>
        block.kind === "list" ? (
          <ul key={index}>
            {block.lines.map((line, at) => (
              <li key={at}>{line}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>{block.lines.join("\n")}</p>
        ),
      )}
    </div>
  );
}
