import { renderToStaticMarkup } from "react-dom/server";
import type { TripProposalReview } from "shared/validations/mcp";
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
