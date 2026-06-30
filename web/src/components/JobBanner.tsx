import type { Job, JobResult } from "../types";

interface Props {
  job: Job | null;
  jobResult: JobResult | null;
  onDismiss: () => void;
}

export function JobBanner({ job, jobResult, onDismiss }: Props) {
  return (
    <>
      {job && (
        <div className="job thinking">
          <span className="spinner" /> Running <strong>{job.label}</strong>… waiting for a{" "}
          <code>/conductor-watch</code> terminal to pick it up.
        </div>
      )}
      {jobResult && (
        <div className={`job ${jobResult.status}`}>
          <button className="x" onClick={onDismiss} title="dismiss">
            ✕
          </button>
          <strong>{jobResult.label}</strong> — {jobResult.status}
          {jobResult.text && <pre>{jobResult.text}</pre>}
        </div>
      )}
    </>
  );
}
