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
    mutationFn: async () => {
      const response = await api.post<ApiResponse<TripProposalReview>>(`${path}/approve`, {});
      return response.data.data;
    },
    onSuccess: (updated) => queryClient.setQueryData(queryKey, updated),
  });

  const proposal = userId ? review.data : undefined;
  const error = review.error ?? approval.error;
  const status = isAxiosError(error) ? error.response?.status : undefined;

  return (
    <main className="min-h-screen bg-brand-cream px-4 py-12 font-body text-[#111]">
      <section className="mx-auto max-w-lg space-y-5 rounded-xl border-2 border-brutal-border bg-white p-6 shadow-[4px_4px_0px_#1a1a1a]">
        <h1 className="font-display text-2xl font-black">Review private trip</h1>
        {error && (
          <p role="alert">
            {status === 409
              ? "This proposal expired. Ask your agent to prepare a new one."
              : status === 404
                ? "Proposal unavailable. Check that you signed in with the account connected to your agent."
                : "Tabi could not load or approve this proposal. Try again."}
          </p>
        )}
        {!proposal && !error && <p role="status">Loading proposal…</p>}
        {proposal && (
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
            {proposal.status === "pending" && status !== 409 && status !== 404 && (
              <>
                <p className="text-sm text-[#6B7280]">
                  Approval expires at {new Date(proposal.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZoneName: "short" })}.
                </p>
                <Button type="button" disabled={approval.isPending} onClick={() => approval.mutate()}>
                  {approval.isPending ? "Approving…" : "Approve private trip"}
                </Button>
              </>
            )}
            {proposal.status === "approved" && (
              <p role="status">Approved. Return to your agent to create the trip.</p>
            )}
            {proposal.tripId && (
              <Button asChild><Link href={`/trips/${proposal.tripId}`}>Open trip</Link></Button>
            )}
          </>
        )}
      </section>
    </main>
  );
}
