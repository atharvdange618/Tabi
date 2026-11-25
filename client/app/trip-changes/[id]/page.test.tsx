import { renderToStaticMarkup } from "react-dom/server";
import { estimateItinerary, type TripProposalReview } from "shared/validations/mcp";
import { describe, expect, it, vi } from "vitest";
import TripChangePage from "./page";

const mocks = vi.hoisted(() => ({ useQuery: vi.fn() }));

vi.mock("@clerk/nextjs", () => ({
  useAuth: () => ({ isLoaded: true, userId: "user_traveler" }),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "proposal" }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: mocks.useQuery,
  useQueryClient: () => ({}),
  useMutation: () => ({ isPending: false }),
}));

const proposal: TripProposalReview = {
  preview: {
    title: "Goa trip",
    departureLocation: "Pune",
    destination: "Goa",
    startDate: "2027-01-10",
    endDate: "2027-01-12",
    travelerCount: null,
    totalBudget: null,
    isPublic: false,
  },
  status: "pending",
  expiresAt: "2027-01-01T10:00:00.000Z",
};

describe("trip approval page", () => {
  it("shows costs and booking actions for the exact itinerary before approval", () => {
    const itinerary = [{
      date: "2027-01-10",
      stops: [{
        title: "Panaji stay", type: "accommodation" as const, location: "Panaji", costPaise: null,
        checks: [{
          label: "Check rooms", status: "unverified" as const,
          action: "Call the hotel before buying tickets.",
          sourceUrl: "https://hotel.example.com/",
          checkedAt: "2026-11-25T10:00:00Z",
        }],
      }],
    }];
    mocks.useQuery.mockReturnValue({
      data: { ...proposal, preview: { ...proposal.preview, itinerary, estimate: estimateItinerary(itinerary, 2000) } },
    });
    const page = renderToStaticMarkup(<TripChangePage />);

    expect(page).toContain("Known subtotal");
    expect(page).toContain("Budget fit unresolved");
    expect(page).toContain("Panaji stay");
    expect(page).toContain("unverified");
    expect(page).toContain("Call the hotel before buying tickets.");
    expect(page).toContain('href="https://hotel.example.com/"');
    expect(page.indexOf("Panaji stay")).toBeLessThan(page.indexOf("Approve private trip"));
  });
  it("shows the private proposal and both undecided fields before approval", () => {
    mocks.useQuery.mockReturnValue({ data: proposal });
    const page = renderToStaticMarkup(<TripChangePage />);

    expect(page).toContain("Jan 10, 2027 → Jan 12, 2027");
    expect(page).toContain("Pune");
    expect(page.match(/Undecided/g)).toHaveLength(2);
    expect(page).toContain("Approve private trip");
  });

  it("asks the traveler to return to the agent once approved", () => {
    mocks.useQuery.mockReturnValue({ data: { ...proposal, status: "approved" } });
    const page = renderToStaticMarkup(<TripChangePage />);

    expect(page).toContain("Return to your agent to create the trip.");
    expect(page).not.toContain("Approve private trip");
  });
});
