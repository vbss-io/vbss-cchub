import { useState } from "react";
import { copyText } from "../../memory-clipboard";

export const SETUP_PROMPT = "Use the cchub MCP: call ops_setup_guide, then help me set up Operations for <describe your business>.";

export function SetupWithClaude() {
  const [copied, setCopied] = useState(false);
  return (
    <details className="ops__details ops__claude">
      <summary>Set up with Claude</summary>
      <div className="ops__stack">
        <p className="ops__text">
          A Claude session that is connected to the Hub MCP can do this setup for you. It reads the setup guide, then creates the projects, sources and agents, tests them, and leaves every new agent as a draft for you to review. Paste this into that session and describe your business where the prompt says so.
        </p>
        <pre className="ops__pre" aria-label="Setup prompt">
          {SETUP_PROMPT}
        </pre>
        <div className="actions ops__actions-start">
          <button
            type="button"
            className="act"
            onClick={() => {
              void copyText(SETUP_PROMPT).then((ok) => {
                setCopied(ok);
                if (ok) setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? "Copied" : "Copy prompt"}
          </button>
        </div>
      </div>
    </details>
  );
}
