"use client";
import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { useLabelResolver } from "@/features/labels/label-ui";
import type { ReportSeason } from "./group-report-period";
import {
  MONTH_LABELS,
  calendarKey,
  reportPeriodLabel,
  shiftReportMonth,
  type ReportPeriod,
} from "./report-period-picker-values";

export function ReportPeriodPicker({
  value,
  seasons,
  onChange,
}: {
  value: ReportPeriod;
  seasons: ReportSeason[];
  onChange: (period: ReportPeriod) => void;
}) {
  const t = useLabelResolver();
  const [open, setOpen] = useState(false),
    [kind, setKind] = useState<ReportPeriod["kind"]>(value.kind);
  const [year, setYear] = useState(new Date().getFullYear()),
    [month, setMonth] = useState(new Date().getMonth() + 1);
  const [seasonId, setSeasonId] = useState(
    value.kind === "season" ? value.seasonId : (seasons[0]?.id ?? ""),
  );
  const [from, setFrom] = useState(
      calendarKey(new Date().getFullYear(), new Date().getMonth() + 1),
    ),
    [to, setTo] = useState(from);
  const yearsFound = seasons.flatMap((season) => [
    season.year,
    ...season.months.flatMap((month) => (month.calendarYear ? [month.calendarYear] : [])),
  ]);
  const minYear = Math.max(2000, Math.min(new Date().getFullYear() - 5, ...yearsFound)),
    maxYear = Math.min(2099, Math.max(new Date().getFullYear() + 1, ...yearsFound));
  const years = Array.from({ length: maxYear - minYear + 1 }, (_, index) => maxYear - index);
  if (!years.includes(year)) years.push(year);
  const yearOptions = years
    .sort((a, b) => b - a)
    .map((value) => ({ value: String(value), label: String(value) }));
  const seasonOptions = seasons.filter((season) => season.year === year);
  const selectedSeason = seasonOptions.some((season) => season.id === seasonId)
    ? seasonId
    : (seasonOptions[0]?.id ?? "");
  const start = from < to ? from : to,
    end = from < to ? to : from;
  const rangeMonths =
    (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
    Number(end.slice(5)) -
    Number(start.slice(5)) +
    1;
  const valid = kind !== "range" || (rangeMonths >= 1 && rangeMonths <= 120);
  function openPicker(next: boolean) {
    if (next) {
      setKind(value.kind);
      let remembered = new Date().getFullYear();
      try {
        const saved = Number(localStorage.getItem("territory-period-year"));
        if (saved >= 2000 && saved <= 2099) remembered = saved;
      } catch {
        /* optional preference */
      }
      setYear(
        value.kind === "month" || value.kind === "financial-year"
          ? value.year
          : value.kind === "season"
            ? (seasons.find((season) => season.id === value.seasonId)?.year ?? remembered)
            : remembered,
      );
      if (value.kind === "month") setMonth(value.month);
      if (value.kind === "season") setSeasonId(value.seasonId);
      if (value.kind === "range") {
        setFrom(value.from);
        setTo(value.to);
      } else if (value.kind === "month") {
        const key = calendarKey(value.year, value.month);
        setFrom(key);
        setTo(key);
      } else if (value.kind === "financial-year") {
        setFrom(calendarKey(value.year, 4));
        setTo(calendarKey(value.year + 1, 3));
      } else {
        const months = seasons.find((season) => season.id === value.seasonId)?.months ?? [];
        const keys = months
          .flatMap((month) =>
            month.calendarYear && month.calendarMonth
              ? [calendarKey(month.calendarYear, month.calendarMonth)]
              : [],
          )
          .sort();
        if (keys.length) {
          setFrom(keys[0]);
          setTo(keys[keys.length - 1]);
        }
      }
    }
    setOpen(next);
  }
  function apply() {
    const next: ReportPeriod =
      kind === "season"
        ? { kind, seasonId: selectedSeason }
        : kind === "financial-year"
          ? { kind, year }
          : kind === "month"
            ? { kind, year, month }
            : { kind, from: start, to: end };
    try {
      localStorage.setItem(
        "territory-period-year",
        String(kind === "range" ? Number(start.slice(0, 4)) : year),
      );
    } catch {
      /* optional preference */
    }
    onChange(next);
    setOpen(false);
  }
  const monthSelect = (key: string, set: (value: string) => void, label: string) => (
    <div className="flex gap-2">
      <NativeSelect
        aria-label={`${label} year`}
        className="w-28"
        value={key.slice(0, 4)}
        options={yearOptions}
        onChange={(event) => set(`${event.target.value}-${key.slice(5)}`)}
      />
      <NativeSelect
        aria-label={`${label} month`}
        className="flex-1"
        value={key.slice(5)}
        options={MONTH_LABELS.map((name, index) => ({
          value: String(index + 1).padStart(2, "0"),
          label: name,
        }))}
        onChange={(event) => set(`${key.slice(0, 4)}-${event.target.value}`)}
      />
    </div>
  );
  return (
    <div className="inline-flex items-center gap-1">
      {value.kind === "month" && (
        <Button
          variant="outline"
          size="icon"
          aria-label="Previous month"
          disabled={value.year === 2000 && value.month === 1}
          onClick={() => onChange(shiftReportMonth(value, -1))}
        >
          <ChevronLeft className="h-4 w-4" />
        </Button>
      )}
      <Dialog open={open} onOpenChange={openPicker}>
        <DialogTrigger asChild>
          <Button variant="outline" className="max-w-[22rem]">
            <CalendarDays className="h-4 w-4 shrink-0" />
            <span className="truncate">{t("territory.action.period")}: {reportPeriodLabel(value, seasons)}</span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{t("territory.period.choose")}</DialogTitle>
            <DialogDescription>
              Select a season, financial year, month or month range.
            </DialogDescription>
          </DialogHeader>
          <div
            className="grid grid-cols-4 gap-1 rounded-md bg-muted p-1"
            role="tablist"
            aria-label="Period type"
          >
            {(
              [
                { kind: "season", label: t("territory.period.season") },
                { kind: "financial-year", label: t("territory.period.financialYear") },
                { kind: "month", label: t("territory.period.month") },
                { kind: "range", label: t("territory.period.range") },
              ] as const
            ).map((tab) => (
              <button
                key={tab.kind}
                role="tab"
                aria-selected={kind === tab.kind}
                onClick={() => setKind(tab.kind)}
                className={cn(
                  "rounded px-2 py-2 text-xs font-medium",
                  kind === tab.kind
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {(kind === "season" || kind === "month") && (
            <div className="flex items-center justify-center gap-2">
              <Button
                variant="outline"
                size="icon"
                aria-label="Previous year"
                disabled={year <= 2000}
                onClick={() => setYear(year - 1)}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <NativeSelect
                aria-label={kind === "month" ? "Month year" : "Season year"}
                className="w-32"
                value={String(year)}
                options={yearOptions}
                onChange={(event) => setYear(Number(event.target.value))}
              />
              <Button
                variant="outline"
                size="icon"
                aria-label="Next year"
                disabled={year >= 2099}
                onClick={() => setYear(year + 1)}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          )}
          {kind === "season" && (
            <NativeSelect
              aria-label="Season"
              placeholder={seasonOptions.length ? "Choose season…" : "No seasons in this year"}
              options={seasonOptions.map((season) => ({ value: season.id, label: season.name }))}
              value={selectedSeason}
              onChange={(event) => setSeasonId(event.target.value)}
            />
          )}
          {kind === "financial-year" && (
            <>
              <NativeSelect
                aria-label="Financial Year"
                options={yearOptions.map((option) => ({
                  ...option,
                  label: `${option.value}–${String(Number(option.value) + 1).slice(-2)}`,
                }))}
                value={String(year)}
                onChange={(event) => setYear(Number(event.target.value))}
              />
              <p className="text-sm text-muted-foreground">
                1 April {year} – 31 March {year + 1}
              </p>
            </>
          )}
          {kind === "month" && (
            <div className="grid grid-cols-3 gap-2">
              {MONTH_LABELS.map((name, index) => (
                <button
                  key={name}
                  aria-label={`${name} ${year}`}
                  aria-pressed={month === index + 1}
                  className={cn(
                    "rounded-md border py-3 text-sm",
                    month === index + 1
                      ? "border-primary bg-primary/10 text-primary"
                      : "hover:bg-muted",
                  )}
                  onClick={() => setMonth(index + 1)}
                >
                  {name.slice(0, 3)}
                </button>
              ))}
            </div>
          )}
          {kind === "range" && (
            <div className="space-y-3">
              <label className="block space-y-1 text-sm">
                <span>{t("territory.period.from")}</span>
                {monthSelect(from, setFrom, "From")}
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t("territory.period.to")}</span>
                {monthSelect(to, setTo, "To")}
              </label>
              {!valid && (
                <p role="alert" className="text-sm text-destructive">
                  Choose a range of up to 10 years.
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button onClick={apply} disabled={!valid || (kind === "season" && !selectedSeason)}>
              Apply
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {value.kind === "month" && (
        <Button
          variant="outline"
          size="icon"
          aria-label="Next month"
          disabled={value.year === 2099 && value.month === 12}
          onClick={() => onChange(shiftReportMonth(value, 1))}
        >
          <ChevronRight className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
