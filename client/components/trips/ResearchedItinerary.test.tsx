import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ApprovedTripResearch, ItineraryEstimate } from "./ResearchedItinerary";

it("shows known amounts, partial days and a shortfall alongside missing prices", () => {
  const markup = renderToStaticMarkup(
    <ItineraryEstimate estimate={{
      daily: [{ date: "2026-12-24", knownPaise: 160000 }, { date: "2026-12-25", knownPaise: 60000 }],
      knownPaise: 220000,
      missing: [{ date: "2026-12-24", title: "GTDC stay" }],
      shortfallPaise: 20000,
    }} />,
  );

  expect(markup).toContain("Known subtotal");
  expect(markup).toContain("₹2,200.00");
  expect(markup).toMatch(/₹1,600\.00<\/span><span[^>]+>known<\/span>/);
  expect(markup).not.toMatch(/₹600\.00<\/span><span[^>]+>known<\/span>/);
  expect(markup).toContain("Over the proposed budget by ₹200.00 or more.");
  expect(markup).toContain("Prices to check");
  expect(markup).toContain("GTDC stay");
});

it("keeps the approved research collapsed and provides a named booking source", () => {
  const markup = renderToStaticMarkup(
    <ApprovedTripResearch itinerary={[{
      date: "2026-12-24",
      stops: [{
        title: "GTDC stay",
        location: "Panaji",
        type: "accommodation",
        costPaise: null,
        checks: [{
          label: "Panaji Residency",
          status: "unverified",
          sourceUrl: "https://goa-tourism.com/stay/panaji-residency/",
          action: "Check rooms for December 24.",
        }],
      }],
    }]} />,
  );

  expect(markup).toMatch(/^<details class="[^"]+"><summary/);
  expect(markup).toContain("Trip research");
  expect(markup).toContain('aria-label="Source for Panaji Residency"');
  expect(markup).toContain("Check rooms for December 24.");
});
