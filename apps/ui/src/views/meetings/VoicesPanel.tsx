import { cancelMeetingAssets, installVoiceAssets } from "../../meetings-api";
import { useAction } from "../../meetings-hooks";
import { assetsProgress, formatBytes } from "../../meetings-model";
import type { MeetingsStatus } from "../../meetings-types";
import { AssetRow } from "./SetupCard";

interface Props {
  status: MeetingsStatus;
  onStatus: (status: MeetingsStatus) => void;
}

export function VoicesPanel({ status, onStatus }: Props) {
  const action = useAction();
  const voices = status.assets.filter((asset) => asset.optional);
  if (!status.platformSupported || voices.length === 0) return null;
  const progress = assetsProgress(voices);
  const otherDownload = status.assets.some((asset) => !asset.optional && asset.state === "downloading");
  const size = formatBytes(voices.reduce((sum, asset) => sum + asset.sizeBytes, 0));
  const call = (request: () => Promise<MeetingsStatus>, fallback: string) =>
    void action.run(async () => onStatus(await request()), fallback);

  return (
    <section className="panel" aria-labelledby="meet-voices-title">
      <div className="meet__sectionhead">
        <h2 id="meet-voices-title" className="meet__title">
          Tell voices apart
        </h2>
        <span className={`tag ${status.voicesReady ? "meet__tag--ok" : "tag--muted"}`}>{status.voicesReady ? "Ready" : "Optional"}</span>
      </div>
      <p className="hint">Numbers the people heard on the computer audio, so you can name them. Voices are compared only during the meeting and nothing about them is saved.</p>
      {!status.voicesReady && (
        <>
          <ul className="meet__assets">
            {voices.map((asset) => (
              <AssetRow key={asset.id} asset={asset} />
            ))}
          </ul>
          <div className="meet__row">
            {progress.busy ? (
              <button type="button" className="act" disabled={action.busy} onClick={() => call(cancelMeetingAssets, "Could not cancel the download.")}>
                Cancel download
              </button>
            ) : (
              <button type="button" className="act" disabled={action.busy || otherDownload} onClick={() => call(installVoiceAssets, "Could not start the download.")}>
                {progress.failed ? "Retry the voice files" : `Download voice files (${size})`}
              </button>
            )}
          </div>
        </>
      )}
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </section>
  );
}
