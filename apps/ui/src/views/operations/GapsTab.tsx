import { fetchOpsProjectGaps } from "../../operations-api";
import { useRemote, type OperationsState } from "../../operations-hooks";
import { dataOf } from "../../operations-model";
import { MissingDataBlock, UnmatchedBlock } from "./gaps";
import { LoadableBlock } from "./parts";

export function GapsTab({ state }: { state: OperationsState }) {
  const gaps = useRemote(fetchOpsProjectGaps, "gaps", state.version, "Could not load the data gaps.");
  const known = dataOf(state.sources) ?? [];
  const names = new Map((dataOf(state.projects) ?? []).map((project) => [project.id, project.name]));
  return (
    <div className="ops__stack">
      <h2 className="ops__title">Data gaps</h2>
      <LoadableBlock value={gaps.value} since={gaps.since} loading="Loading data gaps...">
        {(data) =>
          data.missingSources.length === 0 && data.unmatched.length === 0 ? (
            <p className="empty">Every number has data.</p>
          ) : (
            <>
              <MissingDataBlock sources={data.missingSources} known={known} projectNames={names} />
              <UnmatchedBlock series={data.unmatched} known={known} />
            </>
          )
        }
      </LoadableBlock>
    </div>
  );
}
