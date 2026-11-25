import { Calculator, ChevronDown, ClipboardCheck, ExternalLink } from "lucide-react";
import { estimateItinerary, type TripProposalPayload } from "shared/validations/mcp";
import { computeDuration, formatDisplayTime } from "@/lib/helpers";

type Itinerary = NonNullable<TripProposalPayload["itinerary"]>;

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const dateFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric", month: "short", year: "numeric", timeZone: "UTC",
});
const checkTimeFormat = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});
const formatPaise = (paise: number) => currency.format(paise / 100);
const formatDate = (date: string) => dateFormat.format(new Date(date));

export function ApprovedTripResearch({ itinerary }: { itinerary: Itinerary }) {
  return (
    <details className="group rounded-xl border-2 border-brutal-border bg-white shadow-[4px_4px_0px_#1a1a1a]">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-[10px] p-4 hover:bg-brand-cream focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-brutal-border bg-brand-blue">
          <ClipboardCheck className="size-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-display font-bold">Trip research</span>
          <span className="block text-sm text-[#4b5563]">Approved plan, booking checks and sources</span>
        </span>
        <ChevronDown className="size-4 shrink-0 group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div className="border-t border-brutal-border/20 px-4 py-5 sm:px-6">
        <ResearchedItinerary itinerary={itinerary} />
      </div>
    </details>
  );
}

export function ItineraryEstimate({ estimate }: { estimate: ReturnType<typeof estimateItinerary> }) {
  const { daily, knownPaise, missing, shortfallPaise } = estimate;
  const partialDates = new Set(missing.map(({ date }) => date));
  return (
    <section className="overflow-hidden rounded-xl border-2 border-brutal-border bg-white text-sm shadow-[4px_4px_0px_#1a1a1a]">
      <div className="flex items-center gap-3 border-b border-brutal-border/20 bg-brand-cream px-4 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-brutal-border bg-brand-mint">
          <Calculator className="size-4" aria-hidden="true" />
        </span>
        <h3 className="font-display text-base font-bold">Group cost estimate</h3>
      </div>

      <div className="space-y-4 p-4">
        <p className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="font-semibold">{missing.length ? "Known subtotal" : "Estimated total"}</span>
          <span className="font-display text-2xl font-bold tracking-tight tabular-nums">{formatPaise(knownPaise)}</span>
        </p>

        <dl className="divide-y divide-brutal-border/15 border-y border-brutal-border/15">
          {daily.map(({ date, knownPaise }) => (
            <div key={date} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2">
              <dt><time dateTime={date}>{formatDate(date)}</time></dt>
              <dd className="text-right tabular-nums">
                <span className="font-semibold">{formatPaise(knownPaise)}</span>
                {partialDates.has(date) && <span className="ml-1 text-xs text-[#4b5563]">known</span>}
              </dd>
            </div>
          ))}
        </dl>

        {shortfallPaise !== null && shortfallPaise > 0 && (
          <p className="rounded-lg bg-brand-peach/50 px-3 py-2">
            <strong>Over the proposed budget by {formatPaise(shortfallPaise)}{missing.length ? " or more" : ""}.</strong>
            {" "}Ask your agent to adjust the plan or budget.
          </p>
        )}
        {missing.length > 0 && (
          <div className="rounded-lg bg-brand-lemon/45 px-3 py-2.5">
            <h4 className="font-display font-bold">{shortfallPaise === 0 ? "Budget fit unresolved" : "Prices to check"}</h4>
            <p className="mt-0.5 text-xs leading-relaxed text-[#48432a]">Check these prices for your dates and group size.</p>
            <ul className="mt-2 space-y-2">
              {missing.map(({ title, date }, index) => (
                <li key={index} className="wrap-break-word">
                  <span className="block font-medium">{title}</span>
                  <time dateTime={date} className="block text-xs text-[#48432a]">{formatDate(date)}</time>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

export function ResearchedItinerary({ itinerary }: { itinerary: Itinerary }) {
  return (
    <div className="max-w-3xl space-y-6 text-sm">
      {itinerary.map(({ date, stops }) => (
        <section key={date}>
          <h3 className="border-b-2 border-brutal-border pb-2 font-display text-base font-bold">
            <time dateTime={date}>{formatDate(date)}</time>
          </h3>
          <ol className="divide-y divide-brutal-border/15">
            {stops.map((stop, index) => (
              <li key={index} className="space-y-1.5 wrap-break-word py-3.5">
                <h4 className="font-display font-bold">{stop.title}</h4>
                <p className="text-[#4b5563]">{stop.location}</p>
                {stop.startTime && stop.endTime && (
                  <p className="text-[#4b5563] tabular-nums">
                    {formatDisplayTime(stop.startTime)} to {formatDisplayTime(stop.endTime)}
                    {" · "}{computeDuration(stop.startTime, stop.endTime)}
                  </p>
                )}
                {stop.travel && (
                  <p>
                    {stop.travel.mode} · {stop.travel.minutes === null
                      ? "Travel duration unverified"
                      : `${stop.travel.minutes} min travel estimate`}
                    {stop.travel.sourceUrl && (
                      <>{" · "}<a className="underline" href={stop.travel.sourceUrl} target="_blank" rel="noreferrer">Source</a></>
                    )}
                  </p>
                )}
                {stop.hours && (
                  <p>Opening hours {formatDisplayTime(stop.hours.opens)} to {formatDisplayTime(stop.hours.closes)}
                    {" · "}<a className="underline" href={stop.hours.sourceUrl} target="_blank" rel="noreferrer">Source</a></p>
                )}
                {!stop.hours && ["activity", "sightseeing"].includes(stop.type) && <p>Opening hours unverified</p>}
                {stop.notes && <p>{stop.notes}</p>}
                <p>{stop.costPaise === null ? "Cost unknown" : `Estimated ${formatPaise(stop.costPaise)}`}</p>
                {stop.checks?.map((check, checkIndex) => (
                  <div key={checkIndex} className="mt-3 space-y-1 rounded-lg bg-brand-cream p-3">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold">{check.label}</span>
                      <span className="rounded-md border border-brutal-border/20 bg-white px-1.5 py-0.5 text-xs font-medium capitalize">{check.status}</span>
                      {check.sourceUrl && (
                        <a className="inline-flex items-center gap-1 underline underline-offset-2" href={check.sourceUrl} target="_blank" rel="noreferrer" aria-label={`Source for ${check.label}`}>
                          Source <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      )}
                    </div>
                    <p className="leading-relaxed">{check.action}</p>
                    {check.deadline && <p className="font-semibold">Book by {formatDate(check.deadline)}</p>}
                    {check.from && check.through && <p className="text-xs text-[#4b5563]">Dates checked {formatDate(check.from)} to {formatDate(check.through)}</p>}
                    {check.checkedAt && <p className="text-xs text-[#4b5563]">Checked {checkTimeFormat.format(new Date(check.checkedAt))} IST</p>}
                  </div>
                ))}
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
