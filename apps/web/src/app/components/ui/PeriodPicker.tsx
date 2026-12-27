"use client";

import { useState } from "react";
import { PERIODS, periodDates, type PagePeriod } from "../../lib/pagePeriod";
import PeriodForm from "./PeriodForm";
import SegmentedControl from "./SegmentedControl";

const OPTIONS = [...PERIODS, { key: "custom" as const, label: "Custom" }];

/** Chooses the period of a list of events. */
export default function PeriodPicker({ period, onChange }: { period: PagePeriod; onChange: (period: PagePeriod) => void }) {
  const [editing, setEditing] = useState(false);
  const { from, to } = periodDates(period);

  return (
    <>
      <SegmentedControl
        label="Period"
        options={OPTIONS}
        value={editing ? "custom" : period.range}
        onChange={(range) => {
          setEditing(range === "custom");
          if (range !== "custom") onChange({ range });
        }}
      />
      {editing && (
        <PeriodForm
          from={new Date(from)}
          to={to ? new Date(to) : new Date()}
          onApply={(dates) => {
            setEditing(false);
            onChange({ range: "custom", ...dates });
          }}
          onCancel={() => setEditing(false)}
        />
      )}
    </>
  );
}
