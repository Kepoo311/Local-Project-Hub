import { LOCAL_STATUSES, localStatusBadgeClasses, localStatusValue } from '../lib/badges.js';

// DESIGN.md > Status: the Local status dropdown, shaped like the badge it
// replaces. Shared by the table row and the detail panel so the two never
// disagree about shape or colour; the class string comes from the same map
// StatusBadge uses, so the chip matches the status currently chosen.
//
// `stopRowClick` is for the table: a control inside a row must not also select
// the row (DESIGN.md > Baris project). The detail panel has no row to select,
// so it leaves the events alone.
export default function LocalStatusSelect({ project, onLocalStatusChange, stopRowClick = false }) {
  const status = localStatusValue(project);

  return (
    <select
      aria-label={`Status for ${project.name}`}
      value={status}
      onClick={stopRowClick ? (event) => event.stopPropagation() : undefined}
      onChange={(event) => {
        if (stopRowClick) event.stopPropagation();
        onLocalStatusChange?.(project, event.target.value);
      }}
      className={`cursor-pointer appearance-none rounded-full border px-2 py-0.5 text-label-sm tabular-nums transition-colors ${localStatusBadgeClasses(status)}`}
    >
      {LOCAL_STATUSES.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}
