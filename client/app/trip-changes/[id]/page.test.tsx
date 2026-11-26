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

  it("renders the destructive confirmation with a black label", () => {
    const deletion: TripProposalReview = {
      action: "delete",
      status: "pending",
      expiresAt: proposal.expiresAt,
      preview: {
        action: "delete",
        tripId: "507f1f77bcf86cd799439011",
        title: "Goa trip",
        destination: "Goa",
        startDate: "2027-01-10",
        endDate: "2027-01-12",
        cascadeCounts: {
          days: 3, activities: 5, members: 1, pendingInvites: 0, reservations: 0,
          expenses: 0, settlements: 0, checklists: 0, checklistItems: 0, files: 0,
          comments: 0, polls: 0, notifications: 0, hasBudgetSettings: false,
        },
      },
    };
    mocks.useQuery.mockReturnValue({ data: deletion });
    const page = renderToStaticMarkup(<TripChangePage />);

    const confirmButton = page.match(/<button\b[^>]*>Confirm delete trip<\/button>/)?.[0];
    const classes = confirmButton?.match(/\bclass="([^"]*)"/)?.[1].split(" ");
    expect(confirmButton).toContain('data-variant="destructive"');
    expect(classes).toContain("text-black");
    expect(classes).not.toContain("text-white");
  });
});
