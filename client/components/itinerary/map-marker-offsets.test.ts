import { describe, expect, it } from "vitest";
import { getMarkerOffsets } from "./map-marker-offsets";

describe("map marker offsets", () => {
  it("separates the five Panaji pins while leaving Pune at its original position", () => {
    const offsets = getMarkerOffsets([
      { lat: 15.49, lng: 73.82 },
      { lat: 18.52, lng: 73.85 },
      { lat: 15.49, lng: 73.82 },
      { lat: 15.49, lng: 73.82 },
      { lat: 15.49, lng: 73.82 },
      { lat: 15.49, lng: 73.82 },
    ]);

    expect(offsets[1]).toEqual([0, 0]);
    const panajiOffsets = offsets.filter((_, index) => index !== 1);
    expect(new Set(panajiOffsets.map((offset) => offset.join(","))).size).toBe(5);
    for (const [index, [x, y]] of panajiOffsets.entries()) {
      for (const [otherX, otherY] of panajiOffsets.slice(index + 1)) {
        expect(Math.abs(x - otherX) >= 24 || Math.abs(y - otherY) >= 36).toBe(true);
      }
    }
  });
});
