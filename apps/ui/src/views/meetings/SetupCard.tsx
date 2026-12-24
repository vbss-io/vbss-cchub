import { useAction } from "../../meetings-hooks";
import { cancelMeetingAssets, installMeetingAssets } from "../../meetings-api";
import { assetsProgress, downloadPercent, formatBytes, originHost, shortHash } from "../../meetings-model";
import type { AssetState, MeetingAsset, MeetingsStatus } from "../../meetings-types";

const ASSET_LABELS: Record<AssetState, { label: string; tag: string }> = {
  missing: { label: "Not downloaded", tag: "tag--muted" },
  downloading: { label: "Downloading", tag: "tag--go" },
  verifying: { label: "Verifying", tag: "tag--pend" },
  ready: { label: "Verified", tag: "meet__tag--ok" },
  invalid: { label: "Invalid", tag: "tag--hold" },
};

export function AssetRow({ asset }: { asset: MeetingAsset }) {
  const state = ASSET_LABELS[asset.state];
  const percent = downloadPercent(asset);
  return (
    <li className="meet__asset">
      <div className="meet__row">
        <span className="meet__assetname">{asset.name}</span>
        <span className={`tag ${state.tag}`}>{state.label}</span>
      </div>
      <dl className="meet__facts">
        <div>
          <dt>Publisher</dt>
          <dd>{asset.publisher}</dd>
        </div>
        <div>
          <dt>Version</dt>
          <dd>{asset.version}</dd>
        </div>
        <div>
          <dt>License</dt>
          <dd>{asset.license}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatBytes(asset.sizeBytes)}</dd>
        </div>
        <div>
          <dt>Origin</dt>
          <dd>{originHost(asset.url)}</dd>
        </div>
        <div>
          <dt>SHA-256</dt>
          <dd title={asset.sha256}>
            <code>{shortHash(asset.sha256)}</code>
          </dd>
        </div>
      </dl>
      {asset.state === "downloading" && (
        <div className="meet__row">
          <progress className="meet__progress" max={100} value={percent} aria-label={`Downloading ${asset.name}`} />
          <span className="hint">
            {percent}% · {formatBytes(asset.receivedBytes)} of {formatBytes(asset.sizeBytes)}
          </span>
        </div>
      )}
      {asset.state === "verifying" && <progress className="meet__progress" aria-label={`Verifying ${asset.name}`} />}
      {asset.error && (
        <p className="error" role="alert">
          {asset.error}
        </p>
      )}
    </li>
  );
}

interface Props {
  status: MeetingsStatus;
  onStatus: (status: MeetingsStatus) => void;
}

export function SetupCard({ status, onStatus }: Props) {
  const action = useAction();
  const required = status.assets.filter((asset) => !asset.optional);
  const progress = assetsProgress(required);
  const otherDownload = status.assets.some((asset) => asset.optional && asset.state === "downloading");
  const call = (request: () => Promise<MeetingsStatus>, fallback: string) =>
    void action.run(async () => onStatus(await request()), fallback);

  return (
    <section className="panel" aria-labelledby="meet-setup-title">
      <h2 id="meet-setup-title" className="meet__title">
        Set up Meetings
      </h2>
      {!status.platformSupported && (
        <p className="callout" role="alert">
          Meetings is not supported on this platform.
        </p>
      )}
      {status.platformSupported && !status.engineBinary && (
        <p className="callout" role="alert">
          The meetings engine is missing from this installation.
        </p>
      )}
      <p className="hint">Speech is transcribed on this PC with these files. Nothing is downloaded until you ask, and each file is checked by size and SHA-256.</p>
      <ul className="meet__assets">
        {required.map((asset) => (
          <AssetRow key={asset.id} asset={asset} />
        ))}
      </ul>
      <div className="meet__row">
        {progress.busy ? (
          <button type="button" className="act" disabled={action.busy} onClick={() => call(cancelMeetingAssets, "Could not cancel the download.")}>
            Cancel download
          </button>
        ) : (
          progress.pending &&
          status.platformSupported && (
            <button type="button" className="act act--focus" disabled={action.busy || otherDownload} onClick={() => call(installMeetingAssets, "Could not start the download.")}>
              {progress.failed ? "Retry download and verification" : "Download and verify"}
            </button>
          )
        )}
      </div>
      {action.error && (
        <p className="error" role="alert">
          {action.error}
        </p>
      )}
    </section>
  );
}
