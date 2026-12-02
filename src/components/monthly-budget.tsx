"use client";

import { useState } from "react";
import { toast } from "sonner";
import { NumberField } from "@/components/number-field";
import { Button } from "@/components/ui/button";
import { Money } from "@/components/money";
import type { BudgetRow } from "@/lib/budget-window";

/** Saves a category's monthly amount and puts the previous list back if the save fails. */
export async function saveMonthlyBudget(category: string, monthly: number, restore: () => void) {
  const res = await fetch("/api/budgets", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ category, monthly }),
  }).catch(() => null);
  if (res?.ok) return;
  restore();
  toast.error("Couldn’t save that budget.");
}

/** The monthly amount, with the same Edit and Save as Spending. Clicks stay on the amount and do not open the row. */
export function MonthlyBudgetEdit({
  category,
  monthly,
  onCommit,
  unit,
}: {
  category: string;
  monthly: number;
  onCommit: (monthly: number) => void;
  /** Shown beside the amount when it is not being edited, such as "/ mo" on a phone card. */
  unit?: string;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <span
      className="inline-flex items-center justify-end gap-2"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {editing ? (
        <>
          <NumberField
            className="w-36 shrink-0"
            ariaLabel={`Monthly budget for ${category}`}
            value={monthly}
            onValue={(value) => {
              if (value != null && value !== monthly) onCommit(value);
              setEditing(false);
            }}
            prefix="$"
            suffix="/mo"
            money
            min={0}
            max={1000000}
          />
          <Button type="button" size="sm" onClick={() => setEditing(false)}>
            Save
          </Button>
        </>
      ) : (
        <>
          <Money value={monthly} />
          {unit ? <span className="text-muted-foreground">{unit}</span> : null}
          <Button type="button" size="sm" variant="outline" onClick={() => setEditing(true)}>
            Edit
          </Button>
        </>
      )}
    </span>
  );
}

export function replaceMonthly(list: BudgetRow[], category: string, monthly: number) {
  return list.map((row) => (row.category === category ? { ...row, monthly } : row));
}
