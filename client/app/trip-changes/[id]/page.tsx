"use client";

import { useAuth } from "@clerk/nextjs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { ApiResponse } from "shared/types";
import type { TripProposalReview } from "shared/validations/mcp";
import { ItineraryEstimate, ResearchedItinerary } from "@/components/trips/ResearchedItinerary";
import { Button } from "@/components/ui/button";
import api from "@/lib/axios";
import { formatDateRange } from "@/lib/helpers";

export default function TripChangePage() {
  const { id } = useParams<{ id: string }>();
  const { isLoaded, userId } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["trip-change", userId, id];
  const path = `/api/v1/trip-changes/${encodeURIComponent(id)}`;
  const review = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const response = await api.get<ApiResponse<TripProposalReview>>(path, { signal });
      return response.data.data;
    },
    enabled: isLoaded && !!userId,
    retry: false,
  });
  const approval = useMutation({
    onMutate: () => queryClient.cancelQueries({ queryKey }),
    mutationFn: async (confirmDelete?: boolean) => {
      const response = await api.post<ApiResponse<TripProposalReview>>(
        `${path}/approve`,
        confirmDelete ? { confirmDelete: true } : {},
      );
      return response.data.data;
    },
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
  });

  const proposal = userId ? review.data : undefined;
  const error = review.error ?? approval.error;
  const status = isAxiosError(error) ? error.response?.status : undefined;
  const heading =
    proposal?.action === "delete"
      ? "Confirm trip deletion"
      : proposal?.action === "update"
        ? "Review trip changes"
        : "Review private trip";

  return (
    <main className="min-h-screen bg-brand-cream px-4 py-12 font-body text-[#111]">
      <section className="mx-auto max-w-lg space-y-5 rounded-xl border-2 border-brutal-border bg-white p-6 shadow-[4px_4px_0px_#1a1a1a]">
        <h1 className="font-display text-2xl font-black">{heading}</h1>
        {error && (
          <p role="alert">
            {status === 409
              ? "This proposal expired or the trip changed. Ask your agent to prepare a new one."
              : status === 404
                ? "Proposal unavailable. Check that you signed in with the account connected to your agent."
                : "Tabi could not load or approve this proposal. Try again."}
          </p>
        )}
        {!proposal && !error && <p role="status">Loading proposal…</p>}
        {proposal && proposal.preview.action !== "update" && proposal.preview.action !== "delete" && (
          <>
            <h2 className="wrap-break-word font-display text-xl font-bold">{proposal.preview.title}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2 text-sm">
              <dt className="font-bold">From</dt>
              <dd className="wrap-break-word">{proposal.preview.departureLocation}</dd>
              <dt className="font-bold">Destination</dt>
              <dd className="wrap-break-word">{proposal.preview.destination}</dd>
              <dt className="font-bold">Dates</dt>
              <dd>{formatDateRange(proposal.preview.startDate, proposal.preview.endDate)}</dd>
              <dt className="font-bold">Travelers</dt>
              <dd>{proposal.preview.travelerCount ?? "Undecided"}</dd>
              <dt className="font-bold">Group budget</dt>
              <dd>{proposal.preview.totalBudget === null
                ? "Undecided"
                : new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })
                  .format(proposal.preview.totalBudget)}</dd>
            </dl>
            {proposal.preview.estimate && <ItineraryEstimate estimate={proposal.preview.estimate} />}
            {proposal.preview.itinerary && (
              <section className="space-y-3">
                <h2 className="font-display text-lg font-bold">Proposed itinerary</h2>
                <ResearchedItinerary itinerary={proposal.preview.itinerary} />
              </section>
            )}
          </>
        )}
        {proposal && proposal.preview.action === "update" && (
          <div className="space-y-4 text-sm">
            <h2 className="wrap-break-word font-display text-xl font-bold">{proposal.preview.title}</h2>
            {proposal.preview.fields && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
                {proposal.preview.fields.title && (
                  <>
                    <dt className="font-bold">New title</dt>
                    <dd className="wrap-break-word">{proposal.preview.fields.title}</dd>
                  </>
                )}
                {proposal.preview.fields.description && (
                  <>
                    <dt className="font-bold">New description</dt>
                    <dd className="whitespace-pre-wrap wrap-break-word">{proposal.preview.fields.description}</dd>
                  </>
                )}
                {proposal.preview.fields.destination && (
                  <>
                    <dt className="font-bold">New destination</dt>
                    <dd className="wrap-break-word">{proposal.preview.fields.destination}</dd>
                  </>
                )}
                {(proposal.preview.fields.startDate || proposal.preview.fields.endDate) && (
                  <>
                    <dt className="font-bold">New dates</dt>
                    <dd>
                      {formatDateRange(
                        proposal.preview.fields.startDate ?? proposal.preview.currentStartDate,
                        proposal.preview.fields.endDate ?? proposal.preview.currentEndDate,
                      )}
                    </dd>
                  </>
                )}
                {proposal.preview.fields.travelerCount !== undefined && (
                  <>
                    <dt className="font-bold">Travelers</dt>
                    <dd>{proposal.preview.fields.travelerCount}</dd>
                  </>
                )}
              </dl>
            )}
            {proposal.preview.removedDays.length > 0 && (
              <div className="rounded-lg border border-red-300 bg-red-50 p-3">
                <p className="font-bold text-red-900">Days and activities to be removed</p>
                <ul className="mt-1 list-disc pl-5 text-red-800">
                  {proposal.preview.removedDays.map((day) => (
                    <li key={day.date}>
                      {day.date}
                      {day.activities.length > 0
                        ? ` (${day.activities.map((a) => a.title).join(", ")})`
                        : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {proposal.preview.replacedDays.length > 0 && (
              <div className="space-y-3">
                <p className="font-bold">Itinerary updates</p>
                {proposal.preview.replacedDays.some((day) => day.existingActivities.length > 0) && (
                  <ul className="list-disc pl-5 text-xs text-[#6B7280]">
                    {proposal.preview.replacedDays.map((day) =>
                      day.existingActivities.length > 0 ? (
                        <li key={day.date}>
                          {day.date}: replaces {day.existingActivities.map((a) => a.title).join(", ")}
                        </li>
                      ) : null,
                    )}
                  </ul>
                )}
                <ResearchedItinerary
                  itinerary={proposal.preview.replacedDays.map(({ date, newStops }) => ({ date, stops: newStops }))}
                />
              </div>
            )}
            {proposal.preview.confirmedReservations && proposal.preview.confirmedReservations.length > 0 && (
              <div className="rounded-lg border border-black/15 bg-brand-cream/40 p-3">
                <p className="font-bold">Preserved confirmed reservations</p>
                <ul className="mt-1 list-disc pl-5">
                  {proposal.preview.confirmedReservations.map((res) => (
                    <li key={res.reservationId}>
                      {res.title} ({res.type})
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {proposal.preview.estimate && (
              <div className="rounded-lg border border-black/15 p-3">
                <p className="font-bold">Updated cost estimate</p>
                <p>
                  Known total:{" "}
                  {new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })
                    .format(proposal.preview.estimate.knownPaise / 100)}
                  {" "}(
                  {proposal.preview.estimate.deltaPaise >= 0 ? "+" : ""}
                  {new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })
                    .format(proposal.preview.estimate.deltaPaise / 100)}
                  )
                </p>
                {proposal.preview.estimate.shortfallPaise !== null && proposal.preview.estimate.shortfallPaise > 0 && (
                  <p className="font-semibold text-red-700">
                    Over budget by{" "}
                    {new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" })
                      .format(proposal.preview.estimate.shortfallPaise / 100)}
                  </p>
                )}
                {proposal.preview.estimate.missing.length > 0 && (
                  <p className="text-xs text-[#6B7280]">
                    Unresolved prices: {proposal.preview.estimate.missing.map((m) => `${m.title} (${m.date})`).join(", ")}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {proposal && proposal.preview.action === "delete" && (
          <div className="space-y-3 rounded-lg border-2 border-red-400 bg-red-50 p-4 text-sm text-red-950">
            <h2 className="wrap-break-word font-display text-xl font-bold">{proposal.preview.title}</h2>
            <p>{formatDateRange(proposal.preview.startDate, proposal.preview.endDate)}</p>
            <p className="font-semibold">This permanently deletes the trip and all associated data:</p>
            <ul className="list-disc pl-5">
              <li>{proposal.preview.cascadeCounts.days} days</li>
              <li>{proposal.preview.cascadeCounts.activities} activities</li>
              <li>{proposal.preview.cascadeCounts.reservations} reservations</li>
              <li>{proposal.preview.cascadeCounts.expenses} expenses</li>
              <li>{proposal.preview.cascadeCounts.members} members</li>
              <li>{proposal.preview.cascadeCounts.files} files</li>
            </ul>
          </div>
        )}
        {proposal && proposal.status === "pending" && status !== 409 && status !== 404 && (
          <>
            <p className="text-sm text-[#6B7280]">
              Approval expires at {new Date(proposal.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" })}.
            </p>
            {proposal.action === "delete" ? (
              <Button
                type="button"
                variant="destructive"
                className="text-black"
                disabled={approval.isPending}
                onClick={() => approval.mutate(true)}
              >
                {approval.isPending ? "Confirming deletion…" : "Confirm delete trip"}
              </Button>
            ) : (
              <Button type="button" disabled={approval.isPending} onClick={() => approval.mutate(undefined)}>
                {approval.isPending
                  ? "Approving…"
                  : proposal.action === "update"
                    ? "Approve trip changes"
                    : "Approve private trip"}
              </Button>
            )}
          </>
        )}
        {proposal && proposal.status === "approved" && (
          <p role="status">
            {proposal.action === "delete"
              ? "Deletion confirmed. Return to your agent to delete the trip."
              : proposal.action === "update"
                ? "Approved. Return to your agent to apply the changes."
                : "Approved. Return to your agent to create the trip."}
          </p>
        )}
        {proposal && proposal.tripId && proposal.action !== "delete" && (
          <Button asChild><Link href={`/trips/${proposal.tripId}`}>Open trip</Link></Button>
        )}
        {proposal && proposal.status === "applied" && proposal.action === "delete" && (
          <p role="status">Trip deleted.</p>
        )}
      </section>
    </main>
  );
}
